#!/usr/bin/env ruby
# frozen_string_literal: true

require 'fileutils'
require 'json'
require 'net/http'
require 'openssl'
require 'timeout'

# Standard-library client for the local image-optimizer-ssim HTTP service.
module ImageOptimizerClient
  DEFAULT_ORIGIN = 'http://127.0.0.1:8080'
  DEFAULT_TIMEOUT = 30
  MAX_INPUT_BYTES = 16 * 1024 * 1024
  MAX_RESPONSE_BYTES = 32 * 1024 * 1024
  FORMATS = %w[webp jpeg png avif].freeze

  ORIGIN_RE = %r{\A(https?)://(127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?/?\z}i
  REMOTE_URI_RE = %r{\A\s*(?:[a-z][a-z0-9+.-]*://|(?:data|blob|file):)}i
  TOKEN_RE = /\A[\x21-\x7e]+\z/

  # Transport failure or a response that breaks the service contract.
  class Error < StandardError; end

  # The whole request did not finish within the timeout.
  class RequestTimeout < Error; end

  # A strict target was missed in a response that was otherwise successful.
  class TargetMissed < Error; end

  # The service answered with an HTTP error.
  class ServiceError < Error
    attr_reader :status, :code

    def initialize(status, code, message)
      @status = status
      @code = code
      super([code, message || "HTTP #{status}"].compact.join(': '))
    end
  end

  module_function

  # Returns a hash of the response metadata with the decoded image under "data".
  def optimize(bytes, options = {}, origin: DEFAULT_ORIGIN, timeout: DEFAULT_TIMEOUT)
    options = normalize_options(options)
    payload = { 'imageBase64' => encode_input(bytes), 'options' => wire_options(options) }
    validate_item(post_json(origin, '/v1/optimize', payload, timeout), options)
  end

  # Returns one hash per requested width, in request order.
  def variants(bytes, widths, options = {}, origin: DEFAULT_ORIGIN, timeout: DEFAULT_TIMEOUT)
    validate_widths(widths)
    options = normalize_options(options)
    payload = { 'imageBase64' => encode_input(bytes), 'widths' => widths, 'options' => wire_options(options) }
    items = post_json(origin, '/v1/variants', payload, timeout)['variants']
    raise Error, 'Missing variants array in response' unless items.is_a?(Array)

    results = items.map { |item| validate_item(item, options) }
    unless results.map { |item| item['requestedWidth'] } == widths
      raise Error, 'Response variants do not match the requested widths'
    end

    results
  end

  # The origin is never echoed back, because a rejected one may contain credentials.
  def parse_local_origin(origin)
    match = ORIGIN_RE.match(origin) if origin.is_a?(String)
    raise ArgumentError, 'Origin must be http(s)://127.0.0.1, localhost or [::1], with an optional port only' unless match

    scheme = match[1].downcase
    port = match[3] ? Integer(match[3], 10) : { 'http' => 80, 'https' => 443 }[scheme]
    raise ArgumentError, 'Origin port must be in 1..65535' unless port.between?(1, 65_535)

    { scheme: scheme, host: match[2].downcase.delete('[]'), port: port }
  end

  def read_local_image_bytes(path)
    if !path.is_a?(String) || path.empty? || path.include?("\0") || REMOTE_URI_RE.match?(path)
      raise ArgumentError, 'Only local file paths are allowed'
    end

    # Non-blocking, so opening a FIFO cannot hang before the regular-file check.
    flags = File::RDONLY | File::BINARY
    flags |= File::NONBLOCK if File.const_defined?(:NONBLOCK)
    File.open(path, flags) do |file|
      raise ArgumentError, 'Input path is not a regular file' unless file.stat.file?

      bytes = file.read(MAX_INPUT_BYTES + 1)
      check_input_size(bytes)
      bytes
    end
  end

  # Creates every file exclusively. If one cannot be created, files created by this call are removed.
  def write_exclusive(files)
    created = []
    files.each do |path, data|
      File.open(path, File::WRONLY | File::CREAT | File::EXCL | File::BINARY, 0o644) do |file|
        created << path
        file.write(data)
      end
    end
  rescue StandardError
    FileUtils.rm_f(created)
    raise
  end

  def check_input_size(bytes)
    return if bytes.is_a?(String) && bytes.bytesize.between?(1, MAX_INPUT_BYTES)

    raise ArgumentError, "Input must be a String of 1..#{MAX_INPUT_BYTES} bytes"
  end

  def encode_input(bytes)
    check_input_size(bytes)
    [bytes].pack('m0')
  end

  def validate_widths(widths)
    return if widths.is_a?(Array) && !widths.empty? && widths.all? { |width| width.is_a?(Integer) && width.positive? }

    raise ArgumentError, 'widths must be a non-empty array of positive integers'
  end

  def normalize_options(options)
    raise ArgumentError, 'options must be a Hash' unless options.is_a?(Hash)

    options.transform_keys(&:to_s)
  end

  # "strict" is a client-side rule that the service would reject as unknown.
  def wire_options(options)
    options.reject { |key, _| key == 'strict' }
  end

  def bearer_token
    token = ENV.fetch('BEARER_TOKEN', '')
    return nil if token.empty?
    raise ArgumentError, 'BEARER_TOKEN must contain only visible ASCII characters' unless TOKEN_RE.match?(token)

    token
  end

  def build_connection(origin, timeout)
    target = parse_local_origin(origin)
    # The explicit nil disables proxies from the environment.
    http = Net::HTTP.new(target[:host], target[:port], nil)
    http.use_ssl = target[:scheme] == 'https'
    http.max_retries = 0
    http.open_timeout = http.read_timeout = http.write_timeout = timeout
    http
  end

  def post_json(origin, route, payload, timeout)
    unless timeout.is_a?(Numeric) && timeout.positive? && timeout.to_f.finite?
      raise ArgumentError, 'timeout must be a finite number of seconds above 0'
    end

    http = build_connection(origin, timeout)
    token = bearer_token
    # "identity" stops Net::HTTP from inflating a compressed body past the size limit.
    headers = { 'Content-Type' => 'application/json', 'Accept-Encoding' => 'identity' }
    headers['Authorization'] = "Bearer #{token}" if token
    request = Net::HTTP::Post.new(route, headers)
    request.body = JSON.generate(payload)

    status, body = exchange(http, request, timeout)
    parsed = parse_object(body)
    raise service_error(status, parsed, token) unless status.between?(200, 299)
    raise Error, "HTTP #{status}: invalid JSON response" unless parsed

    parsed
  end

  # Net::HTTP timeouts apply to each read, so the outer timeout bounds the request as a whole.
  def exchange(http, request, timeout)
    Timeout.timeout(timeout) do
      http.start do
        http.request(request) do |response|
          status = response.code.to_i
          # Net::HTTP does not follow redirects. Reject them without reading the body.
          raise Error, "Redirects are disabled (HTTP #{status})" if status.between?(300, 399)

          return [status, read_bounded(response)]
        end
      end
    end
  rescue Timeout::Error
    raise RequestTimeout, "Request did not finish within #{timeout} seconds"
  rescue SystemCallError, SocketError, IOError, OpenSSL::SSL::SSLError, Net::ProtocolError, Net::HTTPBadResponse => e
    raise Error, "Request failed: #{e.class}"
  end

  def read_bounded(response)
    too_large = "Response exceeds #{MAX_RESPONSE_BYTES} bytes"
    raise Error, too_large if response['Content-Length'].to_i > MAX_RESPONSE_BYTES

    body = String.new(encoding: Encoding::BINARY)
    response.read_body do |chunk|
      raise Error, too_large if body.bytesize + chunk.bytesize > MAX_RESPONSE_BYTES

      body << chunk
    end
    body
  end

  def parse_object(body)
    text = body.dup.force_encoding(Encoding::UTF_8)
    parsed = JSON.parse(text) if text.valid_encoding?
    parsed if parsed.is_a?(Hash)
  rescue JSON::ParserError
    nil
  end

  # Error text comes from the peer, so the token is removed in case it was echoed.
  def service_error(status, parsed, token)
    detail = parsed && parsed['error']
    code, message = detail.values_at('code', 'message') if detail.is_a?(Hash)
    code, message = [code, message].map do |text|
      next unless text.is_a?(String) && !text.empty?

      token ? text.gsub(token, '[REDACTED]') : text
    end
    ServiceError.new(status, code, message)
  end

  def validate_item(item, options)
    raise Error, 'Invalid response item' unless item.is_a?(Hash)

    data = decode_base64(item['dataBase64'])
    %w[width height].each do |key|
      raise Error, "Invalid #{key} in response" unless item[key].is_a?(Integer) && item[key].positive?
    end
    raise Error, 'Missing or invalid format in response' unless FORMATS.include?(item['format'])
    if options['format'] && options['format'].to_s != item['format']
      raise Error, "Response format #{item['format']} does not match the requested format"
    end

    validate_targets(item, options)
    item.reject { |key, _| key == 'dataBase64' }.merge('data' => data)
  end

  def decode_base64(text)
    # "m0" is strict RFC 4648: it rejects whitespace, bad padding and non-canonical trailing bits.
    data = text.unpack1('m0') if text.is_a?(String)
    raise Error, 'Missing or invalid dataBase64' if data.nil? || data.empty?

    data
  rescue ArgumentError
    raise Error, 'Missing or invalid dataBase64'
  end

  def validate_targets(item, options)
    actual, target = item.values_at('actualSsim', 'targetSsim')
    raise Error, 'Invalid actualSsim in response' unless ssim?(actual)
    raise Error, 'Invalid targetSsim in response' unless target.nil? || ssim?(target)

    %w[thresholdMet sizeTargetMet].each do |key|
      raise Error, "Invalid #{key} in response" unless [nil, true, false].include?(item[key])
    end
    return unless options['strict'] == true

    # Strict mode needs positive confirmation: a missing flag counts as a miss.
    goal = [target, options['minSsim']].grep(Numeric).max
    if item['thresholdMet'] != true || (goal && actual < goal)
      raise TargetMissed, "Strict SSIM target missed (actualSsim=#{actual})"
    end
    raise TargetMissed, 'Strict size target missed' if item['sizeTargetMet'] != true
  end

  def ssim?(value)
    value.is_a?(Numeric) && value.between?(0, 1)
  end

  def summarize(item)
    item.slice('requestedWidth', 'width', 'height', 'format', 'actualSsim', 'targetSsim', 'thresholdMet', 'sizeTargetMet')
  end

  USAGE = 'Usage: client.rb <optimize input out [optionsJson] | variants input widthsJson outDir [optionsJson]>'

  # Returns the process exit status.
  def run_cli(args)
    command, input, *rest = args
    origin = ENV.fetch('SERVICE_ORIGIN', DEFAULT_ORIGIN)
    if command == 'optimize' && rest.length.between?(1, 2)
      output, options = rest
      result = optimize(read_local_image_bytes(input), JSON.parse(options || '{}'), origin: origin)
      write_exclusive([[output, result['data']]])
      puts JSON.generate(summarize(result))
    elsif command == 'variants' && rest.length.between?(2, 3)
      widths, directory, options = rest
      widths = JSON.parse(widths)
      validate_widths(widths)
      # Files are named by width, so duplicates would collide.
      raise ArgumentError, 'Duplicate widths are not allowed on the command line' if widths.uniq.length != widths.length

      results = variants(read_local_image_bytes(input), widths, JSON.parse(options || '{}'), origin: origin)
      FileUtils.mkdir_p(directory)
      write_exclusive(results.map do |item|
        [File.join(directory, "#{item['requestedWidth']}.#{item['format']}"), item['data']]
      end)
      puts JSON.generate(results.map { |item| summarize(item) })
    else
      warn USAGE
      return 2
    end
    0
  rescue StandardError => e
    warn e.message
    1
  end
end

exit ImageOptimizerClient.run_cli(ARGV) if $PROGRAM_NAME == __FILE__

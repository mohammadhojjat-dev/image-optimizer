# frozen_string_literal: true

# Needs node on PATH and a built engine (npm ci && npm run build). Uses loopback connections only.

require 'minitest/autorun'
require 'open3'
require 'rbconfig'
require 'socket'
require 'tmpdir'
require 'zlib'
require_relative 'client'

# A scripted loopback HTTP server. The block receives the socket and the recorded request.
class FakeService
  attr_reader :requests

  def initialize(tls: nil, &responder)
    @tcp = TCPServer.new('127.0.0.1', 0)
    @listener = tls ? OpenSSL::SSL::SSLServer.new(@tcp, tls) : @tcp
    @scheme = tls ? 'https' : 'http'
    @requests = []
    @responder = responder
    @thread = Thread.new { serve }
  end

  def origin
    "#{@scheme}://127.0.0.1:#{@tcp.addr[1]}"
  end

  def close
    @thread.kill
    @thread.join
    @tcp.close
  end

  private

  def serve
    loop do
      socket = @listener.accept
      begin
        request = read_request(socket)
        @requests << request if request
        @responder.call(socket, request) if request
      ensure
        socket.close
      end
    rescue SystemCallError, IOError, OpenSSL::SSL::SSLError
      next # The client is expected to hang up early in several tests.
    end
  end

  def read_request(socket)
    line = socket.gets or return
    headers = {}
    while (header = socket.gets) && header != "\r\n"
      name, value = header.chomp.split(': ', 2)
      headers[name.downcase] = value
    end
    { line: line.chomp, headers: headers, body: socket.read(headers['content-length'].to_i) }
  end
end

# The real service on an ephemeral port, shared by all tests.
module RealService
  TOKEN = 'ruby-test-token-5f2c'
  ROOT = File.expand_path('../../..', __dir__)

  def self.origin
    @origin ||= start
  end

  def self.start
    raise 'Missing dist/index.js: run "npm ci && npm run build" first' unless File.file?(File.join(ROOT, 'dist/index.js'))

    env = { 'HOST' => '127.0.0.1', 'PORT' => '0', 'BEARER_TOKEN' => TOKEN }
    output, writer = IO.pipe
    pid = Process.spawn(env, 'node', File.join(ROOT, 'service/server.cjs'), out: writer, err: writer)
    writer.close
    Minitest.after_run do
      Process.kill('TERM', pid)
      Process.wait(pid)
    end
    line = Timeout.timeout(20) { output.gets }
    line.to_s[%r{listening on (http://\S+)}, 1] or raise "Service did not start: #{line}"
  end
end

class ClientTest < Minitest::Test
  Client = ImageOptimizerClient
  PROXY_VARIABLES = %w[http_proxy HTTP_PROXY https_proxy HTTPS_PROXY all_proxy ALL_PROXY no_proxy NO_PROXY].freeze

  # A 128x96 RGB gradient PNG built with zlib only.
  PNG = begin
    chunk = ->(type, data) { [data.bytesize].pack('N') + type + data + [Zlib.crc32(type + data)].pack('N') }
    rows = (0...96).map { |y| "\0".b + (0...128).flat_map { |x| [x * 2, y * 2, x + y] }.pack('C*') }.join
    ["\x89PNG\r\n\x1a\n".b, chunk.call('IHDR'.b, [128, 96, 8, 2, 0, 0, 0].pack('NNC5')),
     chunk.call('IDAT'.b, Zlib.deflate(rows)), chunk.call('IEND'.b, ''.b)].join
  end

  ITEM = {
    'dataBase64' => ['image'].pack('m0'), 'format' => 'webp', 'width' => 64, 'height' => 48,
    'actualSsim' => 0.97, 'targetSsim' => 0.95, 'thresholdMet' => true, 'sizeTargetMet' => true
  }.freeze

  def setup
    @saved_env = ENV.to_h
    (PROXY_VARIABLES + %w[BEARER_TOKEN SERVICE_ORIGIN]).each { |name| ENV.delete(name) }
    @services = []
  end

  def teardown
    ENV.replace(@saved_env)
    @services.each(&:close)
  end

  def fake(**options, &responder)
    FakeService.new(**options, &responder).tap { |service| @services << service }
  end

  def reply(socket, status, body, headers = {})
    body = JSON.generate(body) unless body.is_a?(String)
    headers = { 'Content-Length' => body.bytesize, 'Connection' => 'close' }.merge(headers)
    socket.write("HTTP/1.1 #{status} Test\r\n#{headers.map { |k, v| "#{k}: #{v}\r\n" }.join}\r\n#{body}")
  end

  def fake_reply(status, body, headers = {})
    fake { |socket, _| reply(socket, status, body, headers) }
  end

  def cli(*args, env: {})
    Open3.capture3(env, RbConfig.ruby, File.join(__dir__, 'client.rb'), *args)
  end

  def with_input
    Dir.mktmpdir('imgopt-ruby-') do |dir|
      input = File.join(dir, 'input.png')
      File.binwrite(input, PNG)
      yield dir, input
    end
  end

  def assert_webp(bytes)
    assert_equal %w[RIFF WEBP], [bytes[0, 4], bytes[8, 4]]
  end

  # Real service

  def test_real_optimize_and_variants
    ENV['BEARER_TOKEN'] = RealService::TOKEN
    options = { format: 'webp', minSsim: 0.9, strict: true }

    result = Client.optimize(PNG, options.merge(width: 64), origin: RealService.origin)
    assert_equal [64, 48, 'webp', true], result.values_at('width', 'height', 'format', 'thresholdMet')
    assert_operator result['actualSsim'], :>=, 0.9
    assert_equal result['optimizedSize'], result['data'].bytesize
    assert_webp result['data']

    items = Client.variants(PNG, [32, 64, 32], options, origin: RealService.origin)
    assert_equal [[32, 24], [64, 48], [32, 24]], (items.map { |item| item.values_at('width', 'height') })
    items.each { |item| assert_webp item['data'] }
  end

  def test_real_target_failure_and_best_effort
    ENV['BEARER_TOKEN'] = RealService::TOKEN
    impossible = { format: 'webp', maxOutputBytes: 1 }

    error = assert_raises(Client::ServiceError) do
      Client.optimize(PNG, impossible.merge(onThresholdFailure: 'throw'), origin: RealService.origin)
    end
    assert_equal [422, 'THRESHOLD_NOT_MET'], [error.status, error.code]

    assert_equal false, Client.optimize(PNG, impossible, origin: RealService.origin)['sizeTargetMet']
    assert_raises(Client::TargetMissed) do
      Client.optimize(PNG, impossible.merge(strict: true), origin: RealService.origin)
    end
    assert_raises(Client::TargetMissed) do
      Client.variants(PNG, [32], impossible.merge(strict: true), origin: RealService.origin)
    end
  end

  def test_real_service_rejects_missing_and_wrong_tokens
    [nil, 'wrong-token-value'].each do |token|
      ENV['BEARER_TOKEN'] = token
      error = assert_raises(Client::ServiceError) { Client.optimize(PNG, origin: RealService.origin) }
      assert_equal 401, error.status
      refute_includes error.full_message, token if token
    end
  end

  def test_cli_writes_images_and_never_overwrites
    env = { 'SERVICE_ORIGIN' => RealService.origin, 'BEARER_TOKEN' => RealService::TOKEN }
    with_input do |dir, input|
      output = File.join(dir, 'out.webp')
      stdout, stderr, status = cli('optimize', input, output, '{"width":64}', env: env)
      assert status.success?, stderr
      assert_equal 64, JSON.parse(stdout)['width']
      original = File.binread(output)
      assert_webp original

      _, stderr, status = cli('optimize', input, output, '{"width":32}', env: env)
      assert_equal 1, status.exitstatus
      assert_match(/File exists/, stderr)
      assert_equal original, File.binread(output)

      directory = File.join(dir, 'variants')
      _, stderr, status = cli('variants', input, '[32,64]', directory, env: env)
      assert status.success?, stderr
      assert_equal %w[32.webp 64.webp], Dir.children(directory).sort

      # 64.webp exists, so nothing is replaced and the new 48.webp is not left behind.
      before = Dir.children(directory).to_h { |name| [name, File.binread(File.join(directory, name))] }
      _, _, status = cli('variants', input, '[48,64]', directory, '{"minQuality":10,"maxQuality":10}', env: env)
      assert_equal 1, status.exitstatus
      assert_equal before, (Dir.children(directory).to_h { |name| [name, File.binread(File.join(directory, name))] })
    end
  end

  # Command line and files

  def test_cli_rejects_bad_usage_before_any_output
    with_input do |dir, input|
      assert_equal 2, cli('optimize', input).last.exitstatus
      directory = File.join(dir, 'never')
      ['[32,32]', '{"0":32}', '[]', '[0]', 'nope'].each do |widths|
        assert_equal 1, cli('variants', input, widths, directory).last.exitstatus, widths
      end
      refute File.exist?(directory)
    end
  end

  def test_exclusive_output_does_not_follow_symlinks
    Dir.mktmpdir('imgopt-ruby-') do |dir|
      target = File.join(dir, 'target')
      link = File.join(dir, 'link')
      File.symlink(target, link)
      assert_raises(Errno::EEXIST) { Client.write_exclusive([[link, 'data']]) }
      assert File.symlink?(link)
      refute File.exist?(target)
    end
  end

  def test_input_must_be_a_bounded_regular_local_file
    Dir.mktmpdir('imgopt-ruby-') do |dir|
      fifo = File.join(dir, 'fifo')
      File.mkfifo(fifo)
      empty = File.join(dir, 'empty')
      File.write(empty, '')
      large = File.join(dir, 'large')
      File.open(large, 'wb') { |file| file.truncate(Client::MAX_INPUT_BYTES + 1) }

      Timeout.timeout(5) do
        [fifo, empty, large, '', "a\0b", 'https://example.com/a.png', 'file:///etc/hosts', 'data:image/png;base64,AA']
          .each { |path| assert_raises(ArgumentError, path.inspect) { Client.read_local_image_bytes(path) } }
        assert_raises(ArgumentError, Errno::EISDIR) { Client.read_local_image_bytes(dir) }
        assert_raises(Errno::ENOENT) { Client.read_local_image_bytes(File.join(dir, 'missing')) }
      end
    end
  end

  def test_invalid_arguments_never_reach_the_service
    service = fake_reply(200, ITEM)
    [
      -> { Client.optimize('', origin: service.origin) },
      -> { Client.optimize('x' * (Client::MAX_INPUT_BYTES + 1), origin: service.origin) },
      -> { Client.optimize(PNG, [], origin: service.origin) },
      -> { Client.optimize(PNG, origin: service.origin, timeout: 0) },
      -> { Client.optimize(PNG, origin: service.origin, timeout: Float::INFINITY) },
      -> { Client.variants(PNG, [], origin: service.origin) },
      -> { Client.variants(PNG, ['32'], origin: service.origin) }
    ].each { |call| assert_raises(ArgumentError, &call) }
    assert_empty service.requests
  end

  # Origin, redirects, proxies and token

  def test_origin_must_be_loopback
    assert_equal({ scheme: 'http', host: '::1', port: 9000 }, Client.parse_local_origin('http://[::1]:9000/'))
    assert_equal({ scheme: 'https', host: 'localhost', port: 443 }, Client.parse_local_origin('HTTPS://LOCALHOST'))
    [
      nil, '', 'http://example.com:8080', 'http://127.0.0.1.example.com', 'http://127.0.0.2', 'http://0.0.0.0:8080',
      'http://user:secret@127.0.0.1:8080', 'http://127.0.0.1@example.com', 'http://127.0.0.1:8080/path',
      'http://127.0.0.1:8080?x=1', 'http://127.0.0.1:8080#x', 'ftp://127.0.0.1', '127.0.0.1:8080', 'http://127.0.0.1:0',
      'http://127.0.0.1:65536', ' http://127.0.0.1', "http://127.0.0.1\n", "http://example.com\nhttp://127.0.0.1"
    ].each do |origin|
      error = assert_raises(ArgumentError, origin.inspect) { Client.optimize(PNG, origin: origin) }
      refute_includes error.message, 'secret'
    end
  end

  def test_redirects_are_not_followed
    ENV['BEARER_TOKEN'] = 'redirect-token'
    target = fake_reply(200, ITEM)
    [301, 302, 303, 307, 308].each do |status|
      service = fake_reply(status, '', 'Location' => "#{target.origin}/v1/optimize")
      error = assert_raises(Client::Error) { Client.optimize(PNG, origin: service.origin) }
      assert_match(/Redirects are disabled \(HTTP #{status}\)/, error.message)
      assert_equal 1, service.requests.length
    end
    assert_empty target.requests
  end

  def test_environment_proxies_are_bypassed
    proxy = fake_reply(200, ITEM)
    service = fake_reply(200, ITEM)
    PROXY_VARIABLES.first(6).each { |name| ENV[name] = proxy.origin }
    ENV['BEARER_TOKEN'] = 'proxy-token'

    Client.optimize(PNG, origin: service.origin)
    assert_equal [1, 0], [service.requests.length, proxy.requests.length]

    # Ruby skips environment proxies for loopback names by itself, so also check that they are disabled outright.
    http = Client.build_connection('http://localhost:8080', 1)
    refute http.proxy_from_env?
    refute http.proxy?
  end

  def test_token_is_sent_only_in_the_authorization_header
    service = fake_reply(200, ITEM)
    Client.optimize(PNG, origin: service.origin)
    ENV['BEARER_TOKEN'] = 'header-token'
    Client.optimize(PNG, origin: service.origin)

    without, with = service.requests
    refute without[:headers].key?('authorization')
    assert_equal 'Bearer header-token', with[:headers].delete('authorization')
    refute_includes with.inspect, 'header-token'
  end

  def test_token_never_appears_in_output_or_errors
    token = 'confidential-token-91'
    service = fake_reply(400, { error: { code: "BAD-#{token}", message: "echo Bearer #{token}" } })
    with_input do |dir, input|
      output = File.join(dir, 'out.webp')
      env = { 'SERVICE_ORIGIN' => service.origin, 'BEARER_TOKEN' => token }
      stdout, stderr, status = cli('optimize', input, output, env: env)
      assert_equal 1, status.exitstatus
      assert_includes stderr, '[REDACTED]'
      refute_includes stdout + stderr, token
      refute File.exist?(output)
    end

    ["bad #{token}", "#{token}\r\nX-Injected: 1", "#{token}\u00e9"].each do |invalid|
      ENV['BEARER_TOKEN'] = invalid
      error = assert_raises(ArgumentError) { Client.optimize(PNG, origin: service.origin) }
      refute_includes error.full_message, token
    end
    assert_equal 1, service.requests.length
  end

  def test_tls_certificates_are_verified
    key = OpenSSL::PKey::RSA.new(2048)
    certificate = OpenSSL::X509::Certificate.new
    certificate.subject = certificate.issuer = OpenSSL::X509::Name.parse('/CN=127.0.0.1')
    certificate.public_key = key.public_key
    certificate.serial = 1
    certificate.not_before = Time.now - 60
    certificate.not_after = Time.now + 600
    certificate.sign(key, 'SHA256')
    context = OpenSSL::SSL::SSLContext.new
    context.cert = certificate
    context.key = key

    service = fake(tls: context) { |socket, _| reply(socket, 200, ITEM) }
    error = assert_raises(Client::Error) { Client.optimize(PNG, origin: service.origin) }
    assert_match(/SSLError/, error.message)
    assert_empty service.requests
  end

  # Bounded reads and timeouts

  def test_oversized_responses_are_rejected
    declared = fake_reply(200, '', 'Content-Length' => Client::MAX_RESPONSE_BYTES + 1)
    assert_match(/exceeds/, assert_raises(Client::Error) { Client.optimize(PNG, origin: declared.origin) }.message)

    megabyte = 'a' * 1024 * 1024
    sent = 0
    streamed = fake do |socket, _|
      socket.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n")
      64.times do
        socket.write("100000\r\n#{megabyte}\r\n")
        sent += 1
      end
    end
    assert_match(/exceeds/, assert_raises(Client::Error) { Client.optimize(PNG, origin: streamed.origin) }.message)
    assert_operator sent, :<, 64
  end

  def test_compressed_responses_are_not_inflated
    service = fake_reply(200, Zlib.gzip(JSON.generate(ITEM)), 'Content-Encoding' => 'gzip')
    error = assert_raises(Client::Error) { Client.optimize(PNG, origin: service.origin) }
    assert_match(/invalid JSON/, error.message)
    assert_equal 'identity', service.requests.first[:headers]['accept-encoding']
  end

  def test_timeout_covers_silent_and_slow_servers
    silent = fake { |_, _| sleep }
    # Every byte arrives well inside a per-read timeout, so only a total deadline stops this.
    slow = fake do |socket, _|
      socket.write("HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\n")
      1000.times do
        socket.write(' ')
        sleep 0.05
      end
    end
    [silent, slow].each do |service|
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      assert_raises(Client::RequestTimeout) { Client.optimize(PNG, origin: service.origin, timeout: 0.5) }
      assert_in_delta 0.5, Process.clock_gettime(Process::CLOCK_MONOTONIC) - started, 0.4
    end
  end

  def test_connection_failures_are_reported
    server = TCPServer.new('127.0.0.1', 0)
    origin = "http://127.0.0.1:#{server.addr[1]}"
    server.close
    assert_match(/ECONNREFUSED/, assert_raises(Client::Error) { Client.optimize(PNG, origin: origin) }.message)
  end

  # Response validation

  def test_malformed_base64_is_rejected
    body = nil
    service = fake { |socket, _| reply(socket, 200, body) }
    [nil, 5, '', '====', 'QUJD=', 'QUI', "QUJD\n", 'QU JD', 'QUJ-', 'QUJ_', 'QUF=QUJD', 'QUJ=', 'QR==', 'data:QUJD'].each do |data|
      body = ITEM.merge('dataBase64' => data)
      error = assert_raises(Client::Error, data.inspect) { Client.optimize(PNG, origin: service.origin) }
      assert_match(/invalid dataBase64/, error.message)
    end
  end

  def test_invalid_metadata_is_rejected
    body = nil
    service = fake { |socket, _| reply(socket, 200, body) }
    [
      { 'width' => 0 }, { 'height' => '48' }, { 'width' => 1.5 }, { 'format' => '../../x' }, { 'format' => 'png' },
      { 'actualSsim' => nil }, { 'actualSsim' => 1.01 }, { 'targetSsim' => 'high' }, { 'thresholdMet' => 'yes' },
      { 'sizeTargetMet' => 1 }
    ].each do |change|
      body = ITEM.merge(change)
      assert_raises(Client::Error, change.inspect) { Client.optimize(PNG, { format: 'webp' }, origin: service.origin) }
    end
    ['', 'not json', '[]', "{\"a\":\"\xff\"}".b, '{"dataBase64":"QUJD"'].each do |raw|
      body = raw
      error = assert_raises(Client::Error, raw.inspect) { Client.optimize(PNG, origin: service.origin) }
      assert_match(/invalid JSON/, error.message)
    end
  end

  def test_variants_must_match_the_request
    body = nil
    service = fake { |socket, _| reply(socket, 200, body) }
    item = ->(width) { ITEM.merge('requestedWidth' => width) }
    [{}, { variants: {} }, { variants: [nil] }, { variants: [] }, { variants: [item.call(32)] },
     { variants: [item.call(64), item.call(32)] }, { variants: [ITEM, ITEM] }].each do |response|
      body = response
      assert_raises(Client::Error, response.inspect) { Client.variants(PNG, [32, 64], origin: service.origin) }
    end
    body = { variants: [item.call(32), item.call(64)] }
    assert_equal 2, Client.variants(PNG, [32, 64], origin: service.origin).length
  end

  def test_strict_misses_are_rejected_and_best_effort_stays_honest
    body = nil
    service = fake { |socket, _| reply(socket, 200, body) }
    options = { 'minSsim' => 0.95, 'strict' => true }.freeze
    [{ 'thresholdMet' => false }, { 'sizeTargetMet' => false }, { 'thresholdMet' => nil }, { 'actualSsim' => 0.94 },
     { 'targetSsim' => 0.98 }].each do |change|
      body = ITEM.merge(change)
      assert_raises(Client::TargetMissed, change.inspect) { Client.optimize(PNG, options, origin: service.origin) }
      relaxed = Client.optimize(PNG, options.merge('strict' => false), origin: service.origin)
      assert_equal body.values_at('thresholdMet', 'sizeTargetMet', 'actualSsim'),
                   relaxed.values_at('thresholdMet', 'sizeTargetMet', 'actualSsim')
    end
    service.requests.each { |request| assert_equal({ 'minSsim' => 0.95 }, JSON.parse(request[:body])['options']) }
  end

  def test_http_errors_keep_status_and_code
    { '{"error":{"code":"BUSY","message":"later"}}' => ['BUSY', 'BUSY: later'], '{"error":{}}' => [nil, 'HTTP 503'],
      '{"error":"x"}' => [nil, 'HTTP 503'], '<html>' => [nil, 'HTTP 503'] }.each do |body, (code, message)|
      service = fake_reply(503, body)
      error = assert_raises(Client::ServiceError) { Client.optimize(PNG, origin: service.origin) }
      assert_equal [503, message], [error.status, error.message]
      code ? assert_equal(code, error.code) : assert_nil(error.code)
    end
  end
end

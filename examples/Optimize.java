import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;

public class Optimize {
    public static void main(String[] args) {
        if (args.length != 2) {
            System.err.println("Usage: java Optimize <input_path> <output_path>");
            System.exit(2);
        }

        String envBin = System.getenv("IMAGE_OPTIMIZER_CLI");
        String binary = (envBin != null && !envBin.isEmpty()) ? envBin : "image-optimizer-ssim";

        ProcessBuilder pb = new ProcessBuilder(
            binary,
            args[0],
            "--output",
            args[1],
            "--width",
            "800",
            "--json"
        );

        try {
            Process proc = pb.start();
            ByteArrayOutputStream stderrBuf = new ByteArrayOutputStream();
            Thread errThread = new Thread(() -> copyStream(proc.getErrorStream(), stderrBuf));
            errThread.start();

            ByteArrayOutputStream stdoutBuf = new ByteArrayOutputStream();
            copyStream(proc.getInputStream(), stdoutBuf);
            errThread.join();
            int exitCode = proc.waitFor();

            System.err.write(stderrBuf.toByteArray());
            System.out.write(stdoutBuf.toByteArray());
            System.exit(exitCode);
        } catch (IOException | InterruptedException e) {
            System.err.println("Failed to execute " + binary + ": " + e.getMessage());
            System.exit(1);
        }
    }

    private static void copyStream(InputStream in, ByteArrayOutputStream out) {
        byte[] buf = new byte[4096];
        try {
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
        } catch (IOException ignored) {
        }
    }
}

use std::convert::TryFrom;
use std::env;
use std::io::{self, Write};
use std::process::{Command, ExitCode};

fn main() -> ExitCode {
    let args: Vec<String> = env::args().collect();
    if args.len() != 3 {
        eprintln!("Usage: {} <input_path> <output_path>", args[0]);
        return ExitCode::from(2);
    }

    let binary = env::var("IMAGE_OPTIMIZER_CLI")
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "image-optimizer-ssim".to_string());

    let output = match Command::new(&binary)
        .args([&args[1], "--output", &args[2], "--width", "800", "--json"])
        .output()
    {
        Ok(output) => output,
        Err(err) => {
            eprintln!("Failed to execute {}: {}", binary, err);
            return ExitCode::from(1);
        }
    };

    let _ = io::stderr().write_all(&output.stderr);
    let _ = io::stdout().write_all(&output.stdout);

    if !output.status.success() {
        let code = output
            .status
            .code()
            .and_then(|c| u8::try_from(c).ok())
            .filter(|&c| c != 0)
            .unwrap_or(1);
        return ExitCode::from(code);
    }

    ExitCode::SUCCESS
}

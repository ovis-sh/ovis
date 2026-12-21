type OutputError = NodeJS.ErrnoException;

const ended = (stream: NodeJS.WriteStream) => new Promise<OutputError | undefined>((resolve) => {
  const onError = (error: OutputError): void => { stream.off("error", onError); resolve(error); };
  stream.on("error", onError);
  stream.end(() => { stream.off("error", onError); resolve(undefined); });
});

export async function exitAfterOutput(code: number): Promise<never> {
  const stdoutError = await ended(process.stdout);
  if (stdoutError !== undefined && stdoutError.code !== "EPIPE") process.stderr.write(`ovis: could not write output (${stdoutError.code ?? "error"})\n`);
  const stderrError = await ended(process.stderr);
  const failed = [stdoutError, stderrError].find((error) => error !== undefined && error.code !== "EPIPE");
  process.exit(failed === undefined ? code : code || 1);
}

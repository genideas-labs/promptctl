import { formatCommandError, main } from "./cli.js";

export {
  formatCommandError,
  main,
  parseRegistryCommand,
  RegistryCommandParseError,
} from "./cli.js";

export type {
  DiffCommand,
  EditCommand,
  RegistryCommand,
  RegistryListCommand,
  RegistryShowCommand,
  RegistryTagCommand,
  ReportCommand,
  ScanCommand,
  TestCommand,
} from "./cli.js";

declare const process:
  | {
      argv: string[];
      exitCode?: number;
      stdout?: {
        write(chunk: string): void;
      };
      stderr?: {
        write(chunk: string): void;
      };
    }
  | undefined;

function isMainModule(): boolean {
  return (import.meta as { main?: boolean }).main === true;
}

if (isMainModule()) {
  void main(process?.argv.slice(2) ?? []).catch((error: unknown) => {
    if (process !== undefined) {
      process.exitCode = 1;
      process.stderr?.write(`${formatCommandError(error)}\n`);
    }
  });
}

// The one thing the bot must not forget over a restart: a withdrawal of the private reserve that is on its way. Written to a
// new file first, so a crash in between leaves the old one whole; readable by this user only.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { type Pending, type Store } from "./reserve";

export function fileStore(path: string): Store {
  return {
    read: () => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Pending) : null),
    write(p) {
      if (!p) return rmSync(path, { force: true });
      writeFileSync(`${path}.new`, JSON.stringify(p), { mode: 0o600 });
      renameSync(`${path}.new`, path);
    },
  };
}

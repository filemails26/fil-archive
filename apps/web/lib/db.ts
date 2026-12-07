import postgres from "postgres";
import {needed} from "./session";
let client: ReturnType<typeof postgres> | undefined;
export function db() {
  return client ??= postgres(needed("DATABASE_URL"),{max:3,prepare:false});
}

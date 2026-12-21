import { writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { argv, exit, stderr } from "node:process";

import { generateVapidKeys, parsePushConfig } from "./push.ts";

const file = join(homedir(), ".denver-hide-seek-push.json");
const keys = { VAPID_SUBJECT: argv[2], ...(await generateVapidKeys()) };
if (!(await parsePushConfig(keys)).ok) {
    stderr.write("Provide an HTTPS contact URL or mailto address.\n");
    exit(1);
}
try {
    await writeFile(file, JSON.stringify(keys), { flag: "wx", mode: 0o600 });
} catch (error) {
    if (error.code !== "EEXIST") throw error;
    stderr.write(`Kept the existing keys in ${file}.\n`);
    exit(1);
}
stderr.write(
    `Saved new notification keys in ${file}. Keep this file private.\n`,
);

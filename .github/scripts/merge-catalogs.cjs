// Runs as a Git merge driver before dependencies are installed.
const { readFileSync, writeFileSync } = require("node:fs");
const { isDeepStrictEqual: equal } = require("node:util");

const [, , ancestor, current, incoming, path] = process.argv;
const [base, ours, theirs] = [ancestor, current, incoming].map((file) =>
  JSON.parse(readFileSync(file, "utf8")),
);

// Only the merged source knows which keys are still used. Keep one-sided entries until gt generate.
const keys = Object.keys({ ...ours, ...theirs });
const entries = keys.map((key, index) => {
  const comma = index === keys.length - 1 ? "" : ",";
  const entry = (value) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}${comma}`;
  if (!Object.hasOwn(theirs, key) || equal(ours[key], theirs[key])) return entry(ours[key]);
  if (!Object.hasOwn(ours, key) || equal(ours[key], base[key])) return entry(theirs[key]);
  if (equal(theirs[key], base[key])) return entry(ours[key]);
  console.error(`${path}: both sides translated ${key} differently`);
  process.exitCode = 1;
  return ["<<<<<<< ours", entry(ours[key]), "=======", entry(theirs[key]), ">>>>>>> theirs"].join(
    "\n",
  );
});
writeFileSync(current, `{\n${entries.join("\n")}\n}\n`);

#!/usr/bin/env node
import { main } from "../src/cli.js";
import { c } from "../src/util.js";

main(process.argv.slice(2)).then(
  code => { process.exitCode = code ?? 0; },
  err => {
    console.error(`${c.red("error:")} ${err.userFacing ? err.message : err.stack || err}`);
    process.exitCode = 1;
  }
);

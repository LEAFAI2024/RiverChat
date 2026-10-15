'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const root = '/app/client/dist';
const files = [];

function visit(directory, relative) {
  for (const name of fs.readdirSync(directory).sort()) {
    const current = path.join(directory, name);
    const next = relative ? relative + '/' + name : name;
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error('IMAGE_SYMLINK_REFUSED:' + next);
    if (stat.isDirectory()) {
      visit(current, next);
    } else if (stat.isFile()) {
      files.push({
        path: next,
        bytes: stat.size,
        sha256: crypto.createHash('sha256').update(fs.readFileSync(current)).digest('hex'),
      });
    } else {
      throw new Error('IMAGE_NONFILE_REFUSED:' + next);
    }
  }
}

visit(root, '');
process.stdout.write(JSON.stringify({ schema: 1, files }) + '\n');

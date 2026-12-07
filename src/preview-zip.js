'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {deflateRawSync} = require('node:zlib');

const CRC = Uint32Array.from({length: 256}, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n;
});
function crc32(bytes) {
  let n = 0xffffffff;
  for (const b of bytes) n = (n >>> 8) ^ CRC[(n ^ b) & 255];
  return (n ^ 0xffffffff) >>> 0;
}

// A bounded, single-root ZIP32 for generated previews (never from a user archive).
function writePreviewZip(packageDir, files, destination) {
  if (!files.length || files.length > 256) throw Error('ZIP 文件数量超限');
  const local = [], directory = [];
  let offset = 0, directorySize = 0, unpacked = 0;
  for (const file of files) {
    const rel = path.relative(packageDir, file).split(path.sep).join('/');
    const member = path.basename(packageDir) + '/' + rel;
    if (!rel || !member.split('/').every(x => /^[A-Za-z0-9_.-]+$/.test(x) && x !== '.' && x !== '..'))
      throw Error('ZIP 工程文件路径不受支持');
    const name = Buffer.from(member, 'utf8');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || unpacked + stat.size > 32 * 1024 * 1024) throw Error('ZIP 工程文件大小超限');
    const raw = fs.readFileSync(file);
    if (raw.length !== stat.size) throw Error('ZIP 工程文件读取时发生变化');
    unpacked += raw.length;
    const packed = deflateRawSync(raw);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(0x21, 12); // DOS date: 1980-01-01
    header.writeUInt32LE(crc32(raw), 14);
    header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(raw.length, 22);
    header.writeUInt16LE(name.length, 26);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    header.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    directory.push(entry, name);
    directorySize += entry.length + name.length;
    local.push(header, name, packed);
    offset += header.length + name.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);
  if (offset + directorySize + end.length > 16 * 1024 * 1024) throw Error('ZIP 工程包大小超限');
  fs.writeFileSync(destination, Buffer.concat([...local, ...directory, end]), {flag: 'wx'});
}

module.exports = {writePreviewZip};

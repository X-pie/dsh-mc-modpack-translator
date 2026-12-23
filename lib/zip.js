import { closeSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { ensureDir, walkFiles } from './util.js'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(buffer) {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear())
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | (Math.floor(date.getSeconds() / 2) & 0x1f)
  const day = (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f)
  return { time, date: day }
}

function localHeader(nameBuffer, payload, crc, method, uncompressedSize) {
  const header = Buffer.alloc(30)
  const stamp = dosDateTime()
  header.writeUInt32LE(0x04034b50, 0)
  header.writeUInt16LE(20, 4)
  header.writeUInt16LE(0x0800, 6)
  header.writeUInt16LE(method, 8)
  header.writeUInt16LE(stamp.time, 10)
  header.writeUInt16LE(stamp.date, 12)
  header.writeUInt32LE(crc, 14)
  header.writeUInt32LE(payload.length, 18)
  header.writeUInt32LE(uncompressedSize, 22)
  header.writeUInt16LE(nameBuffer.length, 26)
  header.writeUInt16LE(0, 28)
  return Buffer.concat([header, nameBuffer])
}

function centralHeader(nameBuffer, payload, crc, method, offset, uncompressedSize) {
  const header = Buffer.alloc(46)
  const stamp = dosDateTime()
  header.writeUInt32LE(0x02014b50, 0)
  header.writeUInt16LE(20, 4)
  header.writeUInt16LE(20, 6)
  header.writeUInt16LE(0x0800, 8)
  header.writeUInt16LE(method, 10)
  header.writeUInt16LE(stamp.time, 12)
  header.writeUInt16LE(stamp.date, 14)
  header.writeUInt32LE(crc, 16)
  header.writeUInt32LE(payload.length, 20)
  header.writeUInt32LE(uncompressedSize, 24)
  header.writeUInt16LE(nameBuffer.length, 28)
  header.writeUInt16LE(0, 30)
  header.writeUInt16LE(0, 32)
  header.writeUInt16LE(0, 34)
  header.writeUInt16LE(0, 36)
  header.writeUInt32LE(0, 38)
  header.writeUInt32LE(offset, 42)
  return Buffer.concat([header, nameBuffer])
}

/**
 * Write a ZIP archive from in-memory entries. ZIP64 is intentionally refused:
 * a modpack override tree stays below 4 GiB and 65,535 files in practice.
 */
export function writeZip(file, entries) {
  if (entries.length > 0xffff) throw new Error('ZIP 条目超过 65,535，无法打包')
  const locals = []
  const centrals = []
  let offset = 0

  for (const entry of entries) {
    const name = String(entry.name).replaceAll('\\', '/').replace(/^\/+/u, '')
    if (name.length === 0) continue
    const nameBuffer = Buffer.from(name, 'utf8')
    const source = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data)
    const crc = crc32(source)
    let method = 0
    let payload = source
    if (source.length > 64) {
      const compressed = deflateRawSync(source, { level: 6 })
      if (compressed.length < source.length) {
        method = 8
        payload = compressed
      }
    }
    if (payload.length > 0xffffffff) throw new Error(`文件过大，无法写入 ZIP: ${name}`)
    const local = Buffer.concat([localHeader(nameBuffer, payload, crc, method, source.length), payload])
    locals.push(local)
    centrals.push(centralHeader(nameBuffer, payload, crc, method, offset, source.length))
    offset += local.length
  }

  const central = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(centrals.length, 8)
  end.writeUInt16LE(centrals.length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  ensureDir(path.dirname(file))
  writeFileSync(file, Buffer.concat([...locals, central, end]))
  return { file, entries: centrals.length, bytes: offset + central.length + end.length }
}

/**
 * Read only the central-directory entries whose names match `predicate`.
 * Used for mod jars: a 100 MB jar must not be loaded into memory to fetch a
 * handful of lang JSON files.
 */
export function listZipEntryNames(file) {
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size
    const tailLength = Math.min(size, 65557)
    const tail = Buffer.alloc(tailLength)
    readSync(fd, tail, 0, tailLength, size - tailLength)
    let eocd = -1
    for (let offset = tail.length - 22; offset >= 0; offset -= 1) {
      if (tail.readUInt32LE(offset) === 0x06054b50) {
        eocd = offset
        break
      }
    }
    if (eocd === -1) return []
    const count = tail.readUInt16LE(eocd + 10)
    const centralOffset = tail.readUInt32LE(eocd + 16)
    if (count === 0xffff || centralOffset === 0xffffffff) return []
    const centralLength = (size - tailLength + eocd) - centralOffset
    const central = Buffer.alloc(Math.max(0, centralLength))
    readSync(fd, central, 0, central.length, centralOffset)
    const names = []
    let pointer = 0
    for (let index = 0; index < count; index += 1) {
      if (pointer + 46 > central.length || central.readUInt32LE(pointer) !== 0x02014b50) break
      const nameLength = central.readUInt16LE(pointer + 28)
      const extraLength = central.readUInt16LE(pointer + 30)
      const commentLength = central.readUInt16LE(pointer + 32)
      names.push(central.subarray(pointer + 46, pointer + 46 + nameLength).toString('utf8'))
      pointer += 46 + nameLength + extraLength + commentLength
    }
    return names
  } finally {
    closeSync(fd)
  }
}

export function readZipFileEntries(file, predicate) {
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size
    const tailLength = Math.min(size, 65557)
    const tail = Buffer.alloc(tailLength)
    readSync(fd, tail, 0, tailLength, size - tailLength)
    let eocd = -1
    for (let offset = tail.length - 22; offset >= 0; offset -= 1) {
      if (tail.readUInt32LE(offset) === 0x06054b50) {
        eocd = offset
        break
      }
    }
    if (eocd === -1) throw new Error(`不是有效的 ZIP: ${file}`)
    const count = tail.readUInt16LE(eocd + 10)
    const centralOffset = tail.readUInt32LE(eocd + 16)
    if (count === 0xffff || centralOffset === 0xffffffff) throw new Error(`暂不支持 ZIP64: ${file}`)
    const centralLength = (size - tailLength + eocd) - centralOffset
    const central = Buffer.alloc(Math.max(0, centralLength))
    if (central.length > 0) readSync(fd, central, 0, central.length, centralOffset)
    const output = []
    let pointer = 0
    for (let index = 0; index < count; index += 1) {
      if (pointer + 46 > central.length || central.readUInt32LE(pointer) !== 0x02014b50) break
      const method = central.readUInt16LE(pointer + 10)
      const compressedSize = central.readUInt32LE(pointer + 20)
      const uncompressedSize = central.readUInt32LE(pointer + 24)
      const nameLength = central.readUInt16LE(pointer + 28)
      const extraLength = central.readUInt16LE(pointer + 30)
      const commentLength = central.readUInt16LE(pointer + 32)
      const localOffset = central.readUInt32LE(pointer + 42)
      const name = central.subarray(pointer + 46, pointer + 46 + nameLength).toString('utf8')
      pointer += 46 + nameLength + extraLength + commentLength
      if (!predicate(name, uncompressedSize)) continue
      const local = Buffer.alloc(30)
      readSync(fd, local, 0, 30, localOffset)
      if (local.readUInt32LE(0) !== 0x04034b50) continue
      const localNameLength = local.readUInt16LE(26)
      const localExtraLength = local.readUInt16LE(28)
      const dataStart = localOffset + 30 + localNameLength + localExtraLength
      const payload = Buffer.alloc(compressedSize)
      readSync(fd, payload, 0, compressedSize, dataStart)
      let data
      if (method === 0) data = payload
      else if (method === 8) data = inflateRawSync(payload)
      else throw new Error(`不支持的 ZIP 压缩方式 ${method}: ${name}`)
      output.push({ name, data })
    }
    return output
  } finally {
    closeSync(fd)
  }
}

export function zipDirectory(dir, file) {
  const files = walkFiles(dir)
  const entries = files.map((abs) => ({
    name: path.relative(dir, abs).replaceAll('\\', '/'),
    data: readFileSync(abs),
  }))
  return writeZip(file, entries)
}

export function readZip(input) {
  const buffer = Buffer.isBuffer(input) ? input : readFileSync(input)
  let eocd = -1
  const stop = Math.max(0, buffer.length - 65557)
  for (let offset = buffer.length - 22; offset >= stop; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocd = offset
      break
    }
  }
  if (eocd === -1) throw new Error('不是有效的 ZIP：找不到中央目录结尾')
  const count = buffer.readUInt16LE(eocd + 10)
  const centralOffset = buffer.readUInt32LE(eocd + 16)
  if (count === 0xffff || centralOffset === 0xffffffff) throw new Error('暂不支持 ZIP64')

  const entries = []
  let pointer = centralOffset
  for (let index = 0; index < count; index += 1) {
    if (pointer + 46 > buffer.length || buffer.readUInt32LE(pointer) !== 0x02014b50) break
    const method = buffer.readUInt16LE(pointer + 10)
    const compressedSize = buffer.readUInt32LE(pointer + 20)
    const uncompressedSize = buffer.readUInt32LE(pointer + 24)
    const nameLength = buffer.readUInt16LE(pointer + 28)
    const extraLength = buffer.readUInt16LE(pointer + 30)
    const commentLength = buffer.readUInt16LE(pointer + 32)
    const localOffset = buffer.readUInt32LE(pointer + 42)
    const name = buffer.subarray(pointer + 46, pointer + 46 + nameLength).toString('utf8')
    if (name.endsWith('/')) {
      pointer += 46 + nameLength + extraLength + commentLength
      continue
    }
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) break
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    const payload = buffer.subarray(dataStart, dataStart + compressedSize)
    let data
    if (method === 0) data = Buffer.from(payload)
    else if (method === 8) data = inflateRawSync(payload)
    else throw new Error(`不支持的 ZIP 压缩方式 ${method}: ${name}`)
    if (data.length !== uncompressedSize && uncompressedSize !== 0) {
      throw new Error(`ZIP 条目大小不一致: ${name}`)
    }
    entries.push({ name, data })
    pointer += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

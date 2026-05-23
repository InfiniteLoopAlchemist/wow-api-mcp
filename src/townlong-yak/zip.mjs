import { inflateRawSync } from 'node:zlib';
import { readFileSync } from 'node:fs';

/**
 * Minimal pure-JS ZIP reader limited to the bits we need to crack open a
 * townlong-yak build snapshot:
 *   - Reads the End of Central Directory (EOCD) record
 *   - Walks the Central Directory headers to enumerate file entries
 *   - Streams a single entry's payload through zlib.inflateRaw (method 8)
 *     or returns the raw bytes for stored entries (method 0)
 *
 * No support for ZIP64, encryption, multi-disk, or seekable streaming.
 * Townlong-Yak ships standard PKZIP archives well below 4 GiB, so this is
 * sufficient.
 */

const SIG_EOCD = 0x06054b50;
const SIG_CDH = 0x02014b50;
const SIG_LFH = 0x04034b50;

function readUInt16(buf, off) {
	return buf[off] | (buf[off + 1] << 8);
}
function readUInt32(buf, off) {
	return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] * 0x1000000)) >>> 0;
}

/**
 * Locate the End of Central Directory record by scanning backwards from EOF.
 * EOCD must appear within the last 22 + 0xFFFF bytes (comment-size limit).
 */
function findEocd(buf) {
	const maxScan = Math.min(buf.length, 22 + 0xffff);
	const start = buf.length - maxScan;
	for (let p = buf.length - 22; p >= start; p--) {
		if (readUInt32(buf, p) === SIG_EOCD) return p;
	}
	throw new Error('ZIP archive: end-of-central-directory signature not found');
}

/**
 * Parse the central directory and return an array of entry descriptors.
 * Each descriptor exposes:
 *   - name (string, decoded as UTF-8)
 *   - localHeaderOffset (number)
 *   - method (number, 0 = store, 8 = deflate)
 *   - compressedSize, uncompressedSize (numbers)
 *   - crc32 (number)
 */
export function listEntries(buf) {
	const eocd = findEocd(buf);
	const cdCount = readUInt16(buf, eocd + 10);
	const cdSize = readUInt32(buf, eocd + 12);
	const cdOffset = readUInt32(buf, eocd + 16);

	const entries = [];
	let p = cdOffset;
	const end = cdOffset + cdSize;
	for (let i = 0; i < cdCount; i++) {
		if (p >= end || readUInt32(buf, p) !== SIG_CDH) {
			throw new Error(`ZIP archive: central directory header missing at entry ${i}`);
		}
		const method = readUInt16(buf, p + 10);
		const crc32 = readUInt32(buf, p + 16);
		const compressedSize = readUInt32(buf, p + 20);
		const uncompressedSize = readUInt32(buf, p + 24);
		const nameLen = readUInt16(buf, p + 28);
		const extraLen = readUInt16(buf, p + 30);
		const commentLen = readUInt16(buf, p + 32);
		const localHeaderOffset = readUInt32(buf, p + 42);
		const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
		entries.push({ name, method, crc32, compressedSize, uncompressedSize, localHeaderOffset });
		p += 46 + nameLen + extraLen + commentLen;
	}
	return entries;
}

/**
 * Read a single entry's payload and return it as a Buffer. The entry must
 * have been produced by `listEntries` against the same archive buffer.
 */
export function readEntry(buf, entry) {
	const lfh = entry.localHeaderOffset;
	if (readUInt32(buf, lfh) !== SIG_LFH) {
		throw new Error(`ZIP archive: local file header missing for ${entry.name}`);
	}
	const lfhNameLen = readUInt16(buf, lfh + 26);
	const lfhExtraLen = readUInt16(buf, lfh + 28);
	const dataStart = lfh + 30 + lfhNameLen + lfhExtraLen;
	const slice = buf.slice(dataStart, dataStart + entry.compressedSize);
	if (entry.method === 0) return slice;
	if (entry.method === 8) return inflateRawSync(slice);
	throw new Error(`ZIP archive: unsupported compression method ${entry.method} for ${entry.name}`);
}

/**
 * Convenience wrapper to load a zipfile from disk and immediately return its
 * central directory.
 */
export function openZipFile(path) {
	const buf = readFileSync(path);
	return { buf, entries: listEntries(buf) };
}

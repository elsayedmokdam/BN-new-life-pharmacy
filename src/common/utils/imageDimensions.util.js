// Zero-dependency binary image dimension parser & logo validator (PNG & JPEG).
// Guarantees PDFKit & ExcelJS native embedding compatibility and prevents SVG/XSS or distorted uploads.
import { BadRequestException } from "../exceptions/index.js";

export const ALLOWED_LOGO_MIMES = ["image/png", "image/jpeg"];
export const MAX_LOGO_BYTES = 2 * 1024 * 1024; // 2 MB
export const MIN_LOGO_DIMENSION = 64;
export const MAX_LOGO_DIMENSION = 2048;
export const MAX_LOGO_ASPECT_RATIO = 6;

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Extracts `{ width, height, format }` directly from PNG or JPEG binary headers.
 * Returns `null` if the buffer is truncated or not a valid PNG/JPEG image.
 */
export const readImageDimensions = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;

  // PNG: 8-byte signature + IHDR chunk (width at offset 16, height at offset 20)
  if (buffer.subarray(0, 8).equals(PNG_SIG)) {
    const chunkType = buffer.subarray(12, 16).toString("ascii");
    if (chunkType !== "IHDR") return null;
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    if (!width || !height) return null;
    return { width, height, format: "png" };
  }

  // JPEG: starts with SOI marker 0xFF 0xD8, scan for SOF0..SOF3 / SOF5..SOF7 / SOF9..SOF11 / SOF13..SOF15
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 < buffer.length) {
      // Skip padding 0xFF bytes
      while (offset < buffer.length && buffer[offset] !== 0xff) offset += 1;
      while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
      if (offset >= buffer.length) break;

      const marker = buffer[offset];
      offset += 1;

      // Standalone markers without length
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        continue;
      }

      if (offset + 2 > buffer.length) break;
      const segLength = buffer.readUInt16BE(offset);
      if (segLength < 2 || offset + segLength > buffer.length) break;

      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);

      if (isSof && segLength >= 7) {
        const height = buffer.readUInt16BE(offset + 3);
        const width = buffer.readUInt16BE(offset + 5);
        if (!width || !height) return null;
        return { width, height, format: "jpeg" };
      }

      offset += segLength;
    }
  }

  return null;
};

/**
 * Validates logo MIME type, file size, binary dimensions, and aspect ratio.
 */
export const validateLogoImage = ({ buffer, mimeType, size }) => {
  if (!ALLOWED_LOGO_MIMES.includes(mimeType)) {
    throw BadRequestException({
      message: "Pharmacy logo must be a PNG or JPEG image",
    });
  }
  const actualSize = size ?? buffer?.length ?? 0;
  if (actualSize <= 0 || actualSize > MAX_LOGO_BYTES) {
    throw BadRequestException({
      message: "Pharmacy logo must be at most 2MB",
    });
  }
  const dims = readImageDimensions(buffer);
  if (!dims) {
    throw BadRequestException({
      message: "Could not read valid PNG or JPEG image dimensions",
    });
  }
  if (dims.width < MIN_LOGO_DIMENSION || dims.height < MIN_LOGO_DIMENSION) {
    throw BadRequestException({
      message: `Pharmacy logo dimensions must be at least ${MIN_LOGO_DIMENSION}x${MIN_LOGO_DIMENSION} pixels`,
    });
  }
  if (dims.width > MAX_LOGO_DIMENSION || dims.height > MAX_LOGO_DIMENSION) {
    throw BadRequestException({
      message: `Pharmacy logo dimensions must not exceed ${MAX_LOGO_DIMENSION}x${MAX_LOGO_DIMENSION} pixels`,
    });
  }
  const ratio = Math.max(dims.width / dims.height, dims.height / dims.width);
  if (ratio > MAX_LOGO_ASPECT_RATIO) {
    throw BadRequestException({
      message: `Pharmacy logo aspect ratio cannot exceed ${MAX_LOGO_ASPECT_RATIO}:1`,
    });
  }
  return dims;
};

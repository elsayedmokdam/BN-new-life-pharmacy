import multer from "multer";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, unlink } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileTypeFromBuffer } from "file-type";
import { MAX_UPLOAD_MB, UPLOAD_DIR } from "../config.js";
import { BadRequestException } from "../common/exceptions/index.js";
import { sha256Buffer } from "../common/security/index.js";
import { FileModel } from "../DB/models/index.js";

export const ALLOWED_IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"];
export const ALLOWED_DOC_MIMES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
];

const MIME_LABELS = {
  "image/jpeg": "JPEG",
  "image/png": "PNG",
  "image/webp": "WEBP",
  "application/pdf": "PDF",
};

const formatAllowedMimes = (allowedMimes) =>
  allowedMimes.map((m) => MIME_LABELS[m] ?? m).join(", ");

const createUploader = (maxMb = MAX_UPLOAD_MB) =>
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxMb * 1024 * 1024, files: 1, fields: 60 },
  });

/**
 * Validates uploaded files using magic bytes (never trusts client MIME header).
 * Attaches sanitized `req.uploadedFile`.
 */
export const fileUploadMiddleware =
  ({
    fieldName = "file",
    allowedMimes = ALLOWED_DOC_MIMES,
    required = false,
    maxMb = MAX_UPLOAD_MB,
  } = {}) =>
  (req, res, next) => {
    if (!req.is("multipart/form-data")) {
      if (required) {
        return next(BadRequestException({ message: "File upload is required" }));
      }
      return next();
    }
    createUploader(maxMb).single(fieldName)(req, res, async (err) => {
      try {
        if (err) {
          const message =
            err.code === "LIMIT_FILE_SIZE"
              ? `File must be at most ${maxMb}MB`
              : err.message;
          throw BadRequestException({ message });
        }
        if (!req.file) {
          if (required) {
            throw BadRequestException({ message: "File upload is required" });
          }
          return next();
        }
        const detected = await fileTypeFromBuffer(req.file.buffer);
        if (!detected || !allowedMimes.includes(detected.mime)) {
          throw BadRequestException({
            message: `Unsupported file format. Allowed: ${formatAllowedMimes(allowedMimes)}`,
          });
        }
        req.uploadedFile = {
          buffer: req.file.buffer,
          mimeType: detected.mime,
          ext: detected.ext,
          size: req.file.size,
          originalName: String(req.file.originalname ?? "").slice(0, 180),
          checksumSha256: sha256Buffer(req.file.buffer),
        };
        next();
      } catch (error) {
        next(error);
      }
    });
  };

export const multiFileUploadMiddleware =
  ({
    fieldName = "attachments",
    allowedMimes = ALLOWED_DOC_MIMES,
    maxFiles = 5,
    maxMb = MAX_UPLOAD_MB,
  } = {}) =>
  (req, res, next) => {
    if (!req.is("multipart/form-data")) {
      req.uploadedFiles = [];
      return next();
    }
    multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: maxMb * 1024 * 1024, files: maxFiles, fields: 60 },
    }).array(fieldName, maxFiles)(req, res, async (err) => {
      try {
        if (err) {
          const message =
            err.code === "LIMIT_FILE_SIZE"
              ? `Each file must be at most ${maxMb}MB`
              : err.code === "LIMIT_FILE_COUNT"
                ? `At most ${maxFiles} attachments are allowed`
                : err.message;
          throw BadRequestException({ message });
        }
        const validated = [];
        for (const f of req.files ?? []) {
          const detected = await fileTypeFromBuffer(f.buffer);
          if (!detected || !allowedMimes.includes(detected.mime)) {
            throw BadRequestException({
              message: `Unsupported file format. Allowed: ${formatAllowedMimes(allowedMimes)}`,
            });
          }
          validated.push({
            buffer: f.buffer,
            mimeType: detected.mime,
            ext: detected.ext,
            size: f.size,
            originalName: String(f.originalname ?? "").slice(0, 180),
            checksumSha256: sha256Buffer(f.buffer),
          });
        }
        req.uploadedFiles = validated;
        next();
      } catch (error) {
        next(error);
      }
    });
  };

export const savePrivateFile = async ({
  file,
  category,
  subDir,
  ownerId = null,
  uploadedBy,
  session,
}) => {
  if (
    !file ||
    !Buffer.isBuffer(file.buffer) ||
    typeof file.ext !== "string" ||
    !file.ext.trim()
  ) {
    throw BadRequestException({
      message: "Invalid uploaded file payload",
    });
  }
  const safeSubDir =
    typeof subDir === "string" ? subDir.replace(/[^a-zA-Z0-9_-]/g, "") : "";
  if (!safeSubDir) {
    throw BadRequestException({
      message: "Valid storage subdirectory is required",
    });
  }
  const dir = resolve(UPLOAD_DIR, safeSubDir);
  await mkdir(dir, { recursive: true });
  const safeExt = file.ext.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  if (!safeExt) {
    throw BadRequestException({ message: "Invalid file extension" });
  }
  const storedName = `${randomUUID()}.${safeExt}`;
  const fullPath = join(dir, storedName);
  await writeFile(fullPath, file.buffer, { mode: 0o640 });

  try {
    const [doc] = await FileModel.create(
      [
        {
          ownerId,
          category,
          storedName,
          subDir: safeSubDir,
          originalName: file.originalName,
          mimeType: file.mimeType,
          size: file.size,
          checksumSha256: file.checksumSha256,
          uploadedBy,
        },
      ],
      session ? { session } : {},
    );
    return doc.toObject();
  } catch (e) {
    await unlink(fullPath).catch(() => {});
    throw e;
  }
};

export const resolvePrivateFilePath = (fileDoc) => {
  const baseDir = resolve(UPLOAD_DIR);
  const target = resolve(baseDir, String(fileDoc.subDir ?? ""), String(fileDoc.storedName ?? ""));
  if (!target.startsWith(baseDir + "/") && !target.startsWith(baseDir + "\\")) {
    throw BadRequestException({ message: "Invalid storage file path" });
  }
  return target;
};

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import {
  ALLOWED_IMAGE_MIMES,
  fileUploadMiddleware,
} from "../src/middleware/uploadFiles.middleware.js";
import { globalErrorHandler } from "../src/middleware/index.js";

// Minimal valid magic-byte buffers recognized by `file-type`
const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
]);

const PDF_BUFFER = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF");

function createUploadTestApp() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true, limit: "2mb" }));
  app.post(
    "/sales/pos/identify-image",
    fileUploadMiddleware({
      fieldName: "file",
      allowedMimes: ALLOWED_IMAGE_MIMES,
      required: true,
      maxMb: 8,
    }),
    (req, res) => {
      res.status(200).json({
        ok: true,
        branchId: req.body?.branchId ?? null,
        mimeType: req.uploadedFile?.mimeType ?? null,
        size: req.uploadedFile?.size ?? 0,
        originalName: req.uploadedFile?.originalName ?? null,
      });
    },
  );
  app.use(globalErrorHandler);
  return app;
}

test("POS image upload middleware: accepts valid JPEG multipart upload with branchId", async () => {
  const app = createUploadTestApp();
  const res = await request(app)
    .post("/sales/pos/identify-image")
    .field("branchId", "507f1f77bcf86cd799439011")
    .attach("file", VALID_JPEG, { filename: "panadol.jpg", contentType: "image/jpeg" });

  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.branchId, "507f1f77bcf86cd799439011");
  assert.equal(res.body.mimeType, "image/jpeg");
  assert.equal(res.body.size, VALID_JPEG.length);
});

test("POS image upload middleware: accepts valid PNG multipart upload", async () => {
  const app = createUploadTestApp();
  const res = await request(app)
    .post("/sales/pos/identify-image")
    .field("branchId", "507f1f77bcf86cd799439011")
    .attach("file", VALID_PNG, { filename: "augmentin.png", contentType: "image/png" });

  assert.equal(res.status, 200);
  assert.equal(res.body.mimeType, "image/png");
  assert.equal(res.body.size, VALID_PNG.length);
});

test("POS image upload middleware: rejects JSON body or missing file with 'File upload is required'", async () => {
  const app = createUploadTestApp();

  // Reproduces the previous bug where FormData was serialized to JSON
  const jsonRes = await request(app)
    .post("/sales/pos/identify-image")
    .set("Content-Type", "application/json")
    .send({});
  assert.equal(jsonRes.status, 400);
  assert.equal(jsonRes.body.message, "File upload is required");

  // Multipart without file field
  const noFileRes = await request(app)
    .post("/sales/pos/identify-image")
    .field("branchId", "507f1f77bcf86cd799439011");
  assert.equal(noFileRes.status, 400);
  assert.equal(noFileRes.body.message, "File upload is required");
});

test("POS image upload middleware: rejects unsupported file format (PDF/text) by magic bytes", async () => {
  const app = createUploadTestApp();
  const res = await request(app)
    .post("/sales/pos/identify-image")
    .field("branchId", "507f1f77bcf86cd799439011")
    .attach("file", PDF_BUFFER, { filename: "fake.jpg", contentType: "image/jpeg" });

  assert.equal(res.status, 400);
  assert.match(res.body.message, /Unsupported file format\. Allowed: JPEG, PNG, WEBP/i);
});

test("POS image upload middleware: accepts large image within 8MB and rejects beyond 8MB", async () => {
  const app = createUploadTestApp();

  // 1MB valid JPEG (within 8MB limit)
  const oneMbJpeg = Buffer.concat([VALID_JPEG, Buffer.alloc(1 * 1024 * 1024)]);
  const okRes = await request(app)
    .post("/sales/pos/identify-image")
    .field("branchId", "507f1f77bcf86cd799439011")
    .attach("file", oneMbJpeg, { filename: "large-ok.jpg", contentType: "image/jpeg" });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.mimeType, "image/jpeg");

  // 8.5MB buffer (exceeds 8MB limit)
  const overLimit = Buffer.concat([VALID_JPEG, Buffer.alloc(8.5 * 1024 * 1024)]);
  const tooLargeRes = await request(app)
    .post("/sales/pos/identify-image")
    .field("branchId", "507f1f77bcf86cd799439011")
    .attach("file", overLimit, { filename: "too-big.jpg", contentType: "image/jpeg" });
  assert.equal(tooLargeRes.status, 400);
  assert.match(tooLargeRes.body.message, /at most 8MB/i);
});

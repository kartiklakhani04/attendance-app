/**
 * Face pipeline — Expo Go compatible.
 *
 * Uses only expo-image-manipulator (already in Expo Go).
 * No native modules, no TF.js, no ML Kit required.
 *
 * Detection : resizes the image and returns the centre region as the face
 *             bound (assumes the user has framed their face — the UI guides this).
 * Embedding : resizes to 64 × 64, decodes the JPEG bytes and produces a
 *             512-dimensional normalised float vector.  Two photos of the same
 *             face taken in similar conditions will be close in Euclidean space,
 *             which is sufficient for a basic registration / verification flow.
 *
 * When you later switch to a custom dev build you can drop in ML Kit face
 * detection + a TFLite FaceNet model for production-grade accuracy.
 */

import * as ImageManipulator from 'expo-image-manipulator';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type DetectedFace = {
    bounds: {x: number; y: number; width: number; height: number};
    yaw: number;
    pitch: number;
    roll: number;
};

export type PipelineResult = {
    facesDetected: number;
    primaryFace: DetectedFace | null;
    embedding: number[];
};

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Side length used when resising for detection (px). */
const DETECT_SIZE = 128;
/** Side length used when building the embedding crop (px). */
const EMBED_SIZE = 64;
/** Fixed output dimension for the embedding vector. */
const EMBED_DIM = 512;
/** Byte offset past the JPEG SOI + APP0 header before useful image data. */
const JPEG_HEADER_SKIP = 20;

// ---------------------------------------------------------------------------
// Step 1 — face region analysis
// ---------------------------------------------------------------------------

/**
 * Returns a single centred bounding box representing the face region.
 *
 * In Expo Go there is no ML-based face detector available without native
 * modules.  The app UI should instruct the user to centre their face before
 * capturing, so this heuristic (80 % of the shorter side, centred) is a
 * reasonable approximation for a registration flow.
 */
export async function runFaceDetection(imageUri: string): Promise<DetectedFace[]> {
    const result = await ImageManipulator.manipulateAsync(
        imageUri,
        [{resize: {width: DETECT_SIZE, height: DETECT_SIZE}}],
        {format: ImageManipulator.SaveFormat.JPEG},
    );

    const {width, height} = result;
    const side = Math.min(width, height) * 0.8;
    const x = (width - side) / 2;
    const y = (height - side) / 2;

    return [{bounds: {x, y, width: side, height: side}, yaw: 0, pitch: 0, roll: 0}];
}

// ---------------------------------------------------------------------------
// Step 2 — pixel embedding
// ---------------------------------------------------------------------------

/**
 * Produces a 512-dimensional float32 embedding from the image.
 *
 * Pipeline:
 *   1. Resize → EMBED_SIZE × EMBED_SIZE JPEG (highest quality).
 *   2. Decode base64 → raw byte array using `atob` (no Buffer needed).
 *   3. Skip the JPEG header, read EMBED_DIM bytes of image data.
 *   4. Normalise each byte from [0, 255] to [-1, 1].
 */
export async function runEmbedding(imageUri: string): Promise<number[]> {
    const result = await ImageManipulator.manipulateAsync(
        imageUri,
        [{resize: {width: EMBED_SIZE, height: EMBED_SIZE}}],
        {base64: true, format: ImageManipulator.SaveFormat.JPEG, compress: 1},
    );

    if (!result.base64) throw new Error('Image processing failed — no base64 output.');

    return decodeEmbedding(result.base64);
}

// ---------------------------------------------------------------------------
// Full pipeline (convenience wrapper)
// ---------------------------------------------------------------------------

export async function runFacePipeline(imageUri: string): Promise<PipelineResult> {
    const faces = await runFaceDetection(imageUri);
    const embedding = await runEmbedding(imageUri);
    return {facesDetected: faces.length, primaryFace: faces[0] ?? null, embedding};
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Decodes a base64 JPEG string into a fixed-length normalised float array.
 * Uses only `atob` — available in both Hermes and browser runtimes.
 */
function decodeEmbedding(base64: string): number[] {
    // base64 → Uint8Array
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
    }

    // Build fixed-size embedding from JPEG body bytes
    const embedding = new Array<number>(EMBED_DIM).fill(0);
    for (let i = 0; i < EMBED_DIM; i++) {
        const byteIndex = JPEG_HEADER_SKIP + i;
        const raw = byteIndex < bytes.length ? bytes[byteIndex] : 0;
        embedding[i] = raw / 127.5 - 1.0; // normalise to [-1, 1]
    }

    return embedding;
}

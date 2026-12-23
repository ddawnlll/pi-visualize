/**
 * Image signature sniffing and dimension metadata for image artifacts.
 * Uses public Node APIs and public `getImageDimensions` from @earendil-works/pi-tui.
 */

import { getImageDimensions, type ImageDimensions } from "@earendil-works/pi-tui";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function startsWith(buffer: Uint8Array, bytes: number[]): boolean {
	if (buffer.length < bytes.length) return false;
	return bytes.every((byte, index) => buffer[index] === byte);
}

function startsWithAscii(buffer: Uint8Array, offset: number, text: string): boolean {
	if (buffer.length < offset + text.length) return false;
	for (let index = 0; index < text.length; index++) {
		if (buffer[offset + index] !== text.charCodeAt(index)) return false;
	}
	return true;
}

/** Detect a supported inline image format by magic bytes. */
export function detectImageMimeType(bytes: Uint8Array): string | null {
	if (bytes.length < 2) return null;
	const b0 = bytes[0];
	if (b0 === 0xff && startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
	if (b0 === 0x89 && startsWith(bytes, PNG_SIGNATURE)) return "image/png";
	if (b0 === 0x47 && (startsWithAscii(bytes, 0, "GIF87a") || startsWithAscii(bytes, 0, "GIF89a"))) return "image/gif";
	if (b0 === 0x52 && startsWithAscii(bytes, 0, "RIFF") && startsWithAscii(bytes, 8, "WEBP")) return "image/webp";
	return null;
}

export function imageDimensionsFromBase64(base64Data: string, mimeType: string): ImageDimensions | null {
	return getImageDimensions(base64Data, mimeType);
}

import { FlowAPIError } from "@opsai/ui-core/client.js";
import { __ } from "@opsai/ui-core/translate.js";
import { call as frappeCall, upload } from "frappe-ui";

import { tooLargeError } from "./client.js";

// Every request the page makes goes through here, so a Frappe failure reaches the
// store as the FlowAPIError its toasts expect, with the server's message as text.
export async function call(method, args = {}) {
	try {
		return await frappeCall(method, args);
	} catch (error) {
		throw toApiError(error);
	}
}

export async function uploadFile(file, { maxBytes = null } = {}) {
	// The transport refuses a body over its limit before Frappe sees it, and the reply is a bare
	// HTML 413 that the upload helper cannot parse — it falls back to "Upload failed". Say why.
	if (maxBytes && file?.size > maxBytes) throw tooLargeError(file.name, file.size, maxBytes);
	try {
		return await upload(file, { private: true });
	} catch (error) {
		if (isTooLarge(error)) {
			throw tooLargeError(file?.name, file?.size ?? 0, maxBytes, error?.status ?? 413);
		}
		throw toApiError(error);
	}
}

export function deleteFile(name) {
	return call("frappe.client.delete", { doctype: "File", name });
}

export function toApiError(error) {
	if (error instanceof FlowAPIError) return error;
	const message = error?.messages?.find(Boolean) ?? error?.message ?? __("Request failed");
	return new FlowAPIError(error?.status ?? 0, stripTags(message), error);
}

// Frappe messages may carry markup (<code>…</code>); toasts show plain text.
function stripTags(text) {
	return String(text).replace(/<[^>]+>/g, "");
}

// Only treat failures that are actually about size. A bare XHR `error` event is `kind:
// "network"` for any transport problem (dropped connection, blocked request, etc.) — mapping
// that to "too large" made a 6.8 MB PDF claim it exceeded a 25 MB cap.
function isTooLarge(error) {
	if (error?.kind === "file-size") return true;
	if (error?.status === 413) return true;
	return false;
}

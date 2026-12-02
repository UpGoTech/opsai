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
		if (isTooLarge(error, file)) {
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

// frappe-ui reports a 413 as a server error carrying the raw HTML response, and a socket that
// drops a too-large body as `kind: "network"`. Either way the size is what went wrong.
function isTooLarge(error, file) {
	if (error?.kind === "file-size") return true;
	if (error?.status === 413) return true;
	if (error?.kind === "network" && file?.size) return true;
	return false;
}

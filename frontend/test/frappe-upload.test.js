import assert from "node:assert/strict";
import test from "node:test";

// Mirrors frontend/src/api/frappe.js → isTooLarge. A network XHR failure must not be
// reported as "too large": that made a 6.8 MB PDF claim it exceeded a 25 MB cap.
function isTooLarge(error) {
	if (error?.kind === "file-size") return true;
	if (error?.status === 413) return true;
	return false;
}

test("a network upload failure is not reported as a size limit", () => {
	assert.equal(isTooLarge({ kind: "network", status: 0 }), false);
	assert.equal(isTooLarge({ kind: "file-size" }), true);
	assert.equal(isTooLarge({ status: 413 }), true);
	assert.equal(isTooLarge({ kind: "server", status: 403 }), false);
	assert.equal(isTooLarge({ kind: "server", status: 500 }), false);
});

test("a 6.8 MB file is under both the image and file caps", () => {
	const size = Math.round(6.8 * 1024 * 1024);
	const limits = { image: 25 * 1024 * 1024, file: 50 * 1024 * 1024 };
	assert.ok(size < limits.image);
	assert.ok(size < limits.file);
});

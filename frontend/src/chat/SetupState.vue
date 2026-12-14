<template>
	<!-- Empty state until Hermes is configured, or while the brain is disconnected. -->
	<div
		class="flex w-full flex-1 flex-col items-center gap-8 self-stretch justify-center pb-10"
	>
		<div class="flex flex-col items-center gap-4 text-center">
			<div
				v-if="brainMissing"
				class="grid size-14 place-items-center rounded-full bg-surface-gray-2 text-ink-gray-5"
				aria-hidden="true"
			>
				<span class="lucide-brain size-7 opacity-70" />
			</div>
			<BrandMark v-else line :size="28" />
			<div class="flex flex-col gap-1.5">
				<h1 class="text-2xl-semibold text-ink-gray-9">{{ heading }}</h1>
				<p
					v-if="brainMissing"
					class="max-w-md text-pretty text-base italic text-ink-gray-6"
				>
					“{{ quote }}”
				</p>
				<p class="max-w-sm text-pretty text-p-base text-ink-gray-5">{{ subline }}</p>
			</div>
			<span
				v-if="brainMissing"
				class="inline-flex items-center gap-1.5 rounded-full bg-surface-gray-2 px-3 py-1 text-sm text-ink-gray-6"
			>
				<span class="size-1.5 rounded-full bg-surface-gray-5" aria-hidden="true" />
				{{ __("Brain offline") }}
			</span>
		</div>
		<!-- In OpsAi Users: Connect retries Hermes here (error stays on this screen). -->
		<div v-if="brainMissing && hasOpsAiUser" class="flex flex-col items-center gap-3">
			<Button
				variant="solid"
				:label="__('Connect')"
				:loading="connecting"
				:disabled="connecting"
				@click="connect"
			/>
			<p v-if="connectError" class="max-w-sm text-pretty text-center text-sm text-ink-red-5">
				{{ connectError }}
			</p>
		</div>
		<!-- Not in OpsAi Users: ask an admin — no button that opens the Desk form. -->
	</div>
</template>

<script setup>
import { computed, inject, ref } from "vue";
import { Button } from "frappe-ui";
import BrandMark from "@opsai/ui-core/components/BrandMark.vue";
import { __ } from "@opsai/ui-core/translate.js";

import { call } from "../api/frappe.js";

const store = inject("opsai", null);
const page = inject("opsaiPage");
const hasModels = computed(() => page.state.boot.models.length > 0);
const hasOpsAiUser = computed(() => Boolean(page.state.boot.hermes_configured));
const brainMissing = computed(
	() => Boolean(page.state.boot.hermes_configured) && page.state.boot.hermes_connected === false
);

const connecting = ref(false);
const connectError = ref("");

const QUOTES = [
	__("A body without a brain can only wait."),
	__("The agent is awake. Its Hermes brain is not."),
	__("Thought needs a connection — this one is missing."),
	__("OpsAi is here. Hermes stepped away."),
	__("No brain on the line — Connect to think again."),
];

const quote = computed(() => QUOTES[new Date().getDate() % QUOTES.length]);

const greeting = computed(() => {
	const hour = new Date().getHours();
	const name = page.state.boot.user?.full_name?.split(" ")[0];
	if (hour < 5) return name ? __("Hello, {0}", [name]) : __("Hello");
	if (hour < 12) return name ? __("Good morning, {0}", [name]) : __("Good morning");
	if (hour < 17) return name ? __("Good afternoon, {0}", [name]) : __("Good afternoon");
	return name ? __("Good evening, {0}", [name]) : __("Good evening");
});

const heading = computed(() => (brainMissing.value ? __("Brain not connected") : greeting.value));

const ACCESS_LINES = [
	__("Ask an administrator to give you access to OpsAI."),
	__("OpsAI is not enabled for your account yet — ask an administrator for access."),
	__("You are not on the OpsAI user list. Ask an administrator to add you."),
	__("No OpsAI access yet. Ask an administrator to grant it."),
	__("Ask an administrator to enable OpsAI for your account."),
];

const accessLine = computed(() => ACCESS_LINES[new Date().getDate() % ACCESS_LINES.length]);

const subline = computed(() => {
	if (brainMissing.value) {
		return __("Saved Hermes credentials can reconnect from here — click Connect.");
	}
	if (!hasOpsAiUser.value) {
		return accessLine.value;
	}
	if (!hasModels.value) {
		return __("Ask an administrator to finish OpsAI setup for your account.");
	}
	return __("Ask an administrator to enable an agent.");
});

async function connect() {
	if (connecting.value) return;
	connecting.value = true;
	connectError.value = "";
	try {
		const result = await call("opsai.api.connect_hermes");
		if (result?.ok && result?.connected) {
			page.state.boot.hermes_connected = true;
			await store?.refreshModels?.();
			await store?.refreshSessions?.();
			return;
		}
		page.state.boot.hermes_connected = false;
		connectError.value =
			result?.message || __("Could not connect to Hermes. Check credentials in OpsAi Users.");
	} catch (err) {
		page.state.boot.hermes_connected = false;
		connectError.value = err?.message || __("Could not connect to Hermes.");
	} finally {
		connecting.value = false;
	}
}
</script>

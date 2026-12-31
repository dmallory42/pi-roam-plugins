// Runs `/clear` when it's sent. Pi has no way to add a command, so this wraps the message box and checks each message.
// Based on Jan Bureš's side chat plugin.

import { contribute, type FacetHost, type PiRoamPrincipal, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { Components, componentOf, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ComponentEntry } from "@earendil-works/pi-roam/v1/web/kit";
import {
	Composer,
	type ComposerHandle,
	type ComposerProps,
	Transcript,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type ComponentType, useCallback, useEffect, useRef } from "react";
import { isClear } from "./command.ts";
import { Clear } from "./contract.ts";
import { messages } from "./messages.ts";
import { clearPlugin } from "./plugin.ts";

const NO_READ = [] as const;

/** The conversation being cleared, until the new one's message box has the focus. */
let clearing: { session: SessionId; conversation: ConversationKey } | undefined;

export function wrapComposer(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, clearPlugin.id("composer"), (self) => {
		const components = self.registry(Components);
		const entries = self.writable<readonly ComponentEntry[]>([]);
		self.contribute(Components, entries);
		let wrapped: unknown;
		let own: unknown;
		let transcript: unknown;
		self.on(components, ({ value }) => {
			const composer = value?.get(Composer.name)?.value.component;
			const shown = value?.get(Transcript.name)?.value.component;
			if (composer === undefined) return;
			// The transcript plugin was reloaded. Remove the wrapper once to find the new message box.
			if (transcript !== undefined && shown !== transcript) {
				transcript = shown;
				wrapped = undefined;
				own = undefined;
				entries.set([]);
				return;
			}
			transcript = shown;
			if (composer === own || composer === wrapped) return;
			wrapped = composer;
			own = withClear(composer as unknown as ComponentType<ComposerProps>);
			entries.set([componentOf(Composer, own as ComponentType<ComposerProps>, { replaces: true })]);
		});
	});
}

function withClear(Inner: ComponentType<ComposerProps>): ComponentType<ComposerProps> {
	return function ClearComposer(props: ComposerProps) {
		const { t } = useMessages(messages);
		const { session, conversation } = props.where;
		const hold = useHeld(Clear, session === undefined ? undefined : { session }, NO_READ);
		const { ref } = props;
		const box = useRef<ComposerHandle>(null);
		const both = useCallback(
			(handle: ComposerHandle | null) => {
				box.current = handle;
				if (typeof ref === "function") return ref(handle);
				if (ref !== null && ref !== undefined) ref.current = handle;
			},
			[ref],
		);
		// The new conversation gets a new message box, which Pi doesn't focus after a key press.
		useEffect(() => {
			if (clearing === undefined || clearing.session !== session) return;
			if (conversation === undefined || clearing.conversation === conversation) return;
			clearing = undefined;
			box.current?.fill("");
		}, [session, conversation]);
		const send: ComposerProps["send"] = async (parts, how, ctx, handOver) => {
			if (!isClear(parts)) return props.send(parts, how, ctx, handOver);
			// The message box shows the error and keeps the text.
			if (session === undefined || conversation === undefined) throw new Error(t("noChat"));
			if (hold.kind === "loading") throw new Error(t("loading"));
			const can = hold.kind === "ready" ? hold.held.can.configure : undefined;
			if (can === undefined) throw new Error(t("unavailable"));
			clearing = { session, conversation };
			try {
				const cleared = await can.clear({ conversation }, ctx);
				if (cleared.conversation === conversation) clearing = undefined;
			} catch (error) {
				clearing = undefined;
				throw error;
			}
		};
		return <Inner {...props} ref={both} send={send} />;
	};
}

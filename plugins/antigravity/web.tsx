// The page: each step's card, the question a chat that asks first raises, the switch under the message box, and the
// provider's Settings.

import { Button, Text } from "@earendil-works/elanor-react";
import { checkValue, defineFacet, type IdOf, type Static, Translations } from "@earendil-works/pi-roam/v1";
import { ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import {
	CheckRow,
	ErrorLine,
	type RequestFormProps,
	RowList,
	requestForm,
	SmartToyIcon,
	type ThingSettingsProps,
	thingPage,
	useAction,
	useHeld,
	useMessages,
	useThing,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import {
	type CardCall,
	type ComposerButtonProps,
	composerPart,
	type Label,
	type ToolCard,
	toolCard,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo, useState } from "react";
import styles from "./antigravity.module.css";
import { Antigravity, asksFirst, Permission, STEP_TOOL, StepArgs, type StepKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { antigravityPlugin } from "./plugin.ts";

const LABELS = {
	read: "read",
	edit: "edit",
	run: "command",
	search: "search",
	other: "tool",
} as const satisfies Record<StepKind, Label["kind"]>;

const argsOf = ({ args }: CardCall): StepArgs | undefined =>
	args.kind === "object" && checkValue(StepArgs, args.value) === undefined ? (args.value as StepArgs) : undefined;

const VERBS = { read: ["read", "reading"], edit: ["edited", "editing"] } as const;

const label =
	(running: 0 | 1) =>
	(call: CardCall): Label => {
		const { title, kind } = argsOf(call) ?? { title: "Antigravity", kind: "other" as const };
		const verb = kind === "read" || kind === "edit" ? VERBS[kind][running] : "did";
		return { kind: LABELS[kind], verb: messages.message(verb, title), object: title };
	};

const card: ToolCard = {
	describe: label(0),
	running: label(1),
	summary: (count) => ({ message: messages.message("worked"), count }),
	// A command's last words; a file's name says enough.
	description: (call) =>
		argsOf(call)?.kind === "run" ? call.output?.trimEnd().split("\n").at(-1)?.slice(0, 200) : undefined,
	input: (call) => {
		const args = argsOf(call);
		return args?.kind === "run" ? { code: args.title, language: "bash" } : null;
	},
	outputLanguage: (call) => (argsOf(call)?.kind === "edit" ? "diff" : undefined),
};

function PermissionForm({
	input,
	canAnswer,
	pending,
	refreshing,
	status,
	answer,
}: RequestFormProps<Static<typeof Permission.input>, Static<typeof Permission.answer>>) {
	const [error, setError] = useState<string>();
	if (status !== "open") return null;
	return (
		<div className={styles.form}>
			{input.detail === "" ? null : <pre className={styles.detail}>{input.detail}</pre>}
			<ErrorLine text={error} />
			<div className={styles.actions}>
				{input.options.map(({ id, name, allows }) => (
					<Button
						density="compact"
						disabled={!canAnswer || pending || refreshing}
						hierarchy={allows ? "primary" : "secondary"}
						key={id}
						onClick={() => {
							setError(undefined);
							answer({ choice: id }).catch((why: unknown) =>
								setError(why instanceof Error ? why.message : String(why)),
							);
						}}
					>
						{name}
					</Button>
				))}
			</div>
		</div>
	);
}

const MODEL = ["model"] as const;
const ASKING = ["asking"] as const;

/** Under the message box of a chat that uses Antigravity: whether it asks first. */
function AskSwitch({ where: { workspace, session, conversation } }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const params = useMemo(
		() => (session === undefined || conversation === undefined ? undefined : { session, conversation }),
		[session, conversation],
	);
	const choice = useHeld(ConversationChoice, params, MODEL);
	const provider = choice.kind === "ready" ? choice.held.data.model?.provider : undefined;
	const things = useThings(workspace, { kind: Antigravity });
	const thing = things.kind === "ready" ? things.rows.find((row) => row.thing === provider)?.thing : undefined;
	const hold = useThing(Antigravity, workspace, thing as IdOf<typeof Antigravity> | undefined, ASKING);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	if (held === undefined || session === undefined) return null;
	const asks = asksFirst(held.data.asking, session);
	const configure = held.can.configure;
	return (
		<Button
			aria-pressed={asks}
			className={styles.asking}
			density="compact"
			disabled={configure === undefined || action.pending}
			hierarchy="tertiary"
			onClick={() => void action.run((ctx) => configure!.setAsking({ session, ask: !asks }, ctx))}
			title={action.error ?? t(asks ? "asksWhy" : "freeWhy")}
		>
			{t(asks ? "asks" : "free")}
		</Button>
	);
}

const SETTINGS = ["info", "models", "asking"] as const;

function Settings({ held, readOnly }: ThingSettingsProps<typeof Antigravity, typeof SETTINGS>) {
	const { t } = useMessages(messages);
	const asking = useAction(held);
	const models = useAction(held);
	const configure = readOnly ? undefined : held.can.configure;
	const manage = readOnly ? undefined : held.can.manage;
	const { info, asking: now } = held.data;
	const count = held.data.models.rows.length;
	return (
		<div className={styles.settings}>
			<Text>{info.status === "signedIn" ? t("ready", count) : t("notReady")}</Text>
			{info.catalog.kind === "failed" ? <ErrorLine text={info.catalog.details} /> : null}
			<RowList>
				<CheckRow
					checked={now.everywhere}
					description={t("askEverywhereWhy")}
					disabled={asking.pending}
					label={t("askEverywhere")}
					onChange={
						configure === undefined
							? undefined
							: (ask) => void asking.run((ctx) => configure.setAsking({ ask }, ctx))
					}
				/>
			</RowList>
			<ErrorLine text={asking.error ?? models.error} />
			{manage === undefined ? null : (
				<Button
					density="compact"
					hierarchy="secondary"
					onClick={() => void models.run((ctx) => manage.refreshModels({}, ctx))}
					pending={models.pending}
				>
					{t("refresh")}
				</Button>
			)}
		</div>
	);
}

export default defineFacet((_host, self) => {
	thingPage(self, Antigravity, {
		title: messages.message("title"),
		icon: SmartToyIcon,
		views: [],
		configuration: true,
		settings: { component: Settings, read: SETTINGS },
	});
	toolCard(self, STEP_TOOL, card);
	requestForm(self, Permission, PermissionForm);
	composerPart(self, { slot: "footer", part: antigravityPlugin.id("asking"), component: AskSwitch });
	self.contribute(Translations, messages.translations);
});

// What each Pi session runs, and what that uses: Pi itself, its agent's commands, its terminals.
import { Card, Heading, Stack, Table, Text } from "@earendil-works/elanor-react";
import type { ReactNode } from "react";
import { between, clip, muted, panel, share } from "./charts.tsx";
import { size } from "./timeline-view.tsx";
import type { Part, SessionUse } from "./usage.ts";

const KINDS = { pi: "Pi", command: "Command", terminal: "Terminal" } as const;
const ORDER = ["pi", "command", "terminal"];
/** What a part is called, and what runs in it. */
function named(p: Part): { name: string; detail: string } {
	const programs = p.programs.slice(0, 3).join(", ") + (p.programs.length > 3 ? ` +${p.programs.length - 3}` : "");
	if (p.kind === "pi") return { name: "Pi", detail: "" };
	if (p.kind === "command") return { name: programs || "Shell", detail: "Command" };
	const own = /^Terminal \d+$/.test(p.name);
	return { name: p.name, detail: [own ? "" : KINDS.terminal, programs || "Idle"].filter(Boolean).join(" · ") };
}
export function Sessions({
	sessions,
	name,
	coreCount,
}: {
	sessions: SessionUse[];
	name: (id: string) => ReactNode;
	coreCount: number;
}) {
	if (sessions.length === 0) return <Text style={muted}>No sessions running.</Text>;
	return (
		<Stack align="stretch" gap="medium">
			{sessions.map((s) => (
				<Card key={s.session} style={panel}>
					<Stack align="stretch" gap="small">
						<Stack direction="row" wrap="wrap" align="center" gap="small" style={between}>
							<Heading level={2} size={4} style={{ ...clip, maxWidth: "100%" }}>
								{name(s.session)}
							</Heading>
							<Text style={muted}>
								{share(s.cpu, coreCount)} CPU · {size(s.mem)}
							</Text>
						</Stack>
						<Table.Container>
							<Table.Root aria-label="Running in this session">
								<Table.Head>
									<Table.Row>
										<Table.HeaderCell>Name</Table.HeaderCell>
										<Table.HeaderCell align="end">CPU</Table.HeaderCell>
										<Table.HeaderCell align="end">Memory</Table.HeaderCell>
									</Table.Row>
								</Table.Head>
								<Table.Body>
									{[...s.parts]
										.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || b.cpu - a.cpu)
										.map((p, i) => {
											const { name, detail } = named(p);
											return (
												<Table.Row key={`${p.kind}${p.name}${i + 1}`}>
													<Table.Cell>
														{name}{" "}
														{detail && <span style={{ ...muted, marginInlineStart: 6 }}>{detail}</span>}
													</Table.Cell>
													<Table.Cell align="end">{share(p.cpu, coreCount)}</Table.Cell>
													<Table.Cell align="end">{size(p.mem)}</Table.Cell>
												</Table.Row>
											);
										})}
								</Table.Body>
							</Table.Root>
						</Table.Container>
					</Stack>
				</Card>
			))}
		</Stack>
	);
}

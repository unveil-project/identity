import { describe, expect, it } from "vitest";
import type { GitHubEvent } from "../src/providers/github";
import { event, reportGitHub, user } from "./utils/events";

type PROptions = {
	minutesOpen?: number;
	ending?: "closed" | "merged";
};

function prEvent(
	action: string,
	time: number,
	repo: string,
	number: number,
): GitHubEvent {
	return event("PullRequestEvent", new Date(time).toISOString(), repo, {
		action,
		pull_request: { number },
	});
}

/** One PR per repo, a day apart, opened and then ended by the account. */
function openAndEnd(
	repos: string[],
	{ minutesOpen = 2, ending = "closed" }: PROptions = {},
): GitHubEvent[] {
	return repos.flatMap((repo, index) => {
		const openedAt = Date.UTC(2026, 2, 1 + index, 9);
		const endedAt = openedAt + minutesOpen * 60_000;

		return [
			prEvent("opened", openedAt, repo, index),
			prEvent(ending, endedAt, repo, index),
		];
	});
}

function selfClosedFlagOf(events: GitHubEvent[]) {
	return reportGitHub({ user: user(), events }).flags.find(
		(flag) => flag.id === "self-closed-spray",
	);
}

const manyOwners = Array.from({ length: 8 }, (_, i) => `owner-${i}/repo`);
const oneOwner = Array.from({ length: 8 }, (_, i) => `owner/repo-${i}`);
const ownRepos = Array.from({ length: 8 }, (_, i) => `User/repo-${i}`);

describe("self-closed PR spam", () => {
	it("flags PRs closed within minutes, repeatedly, across projects", () => {
		const flag = selfClosedFlagOf(openAndEnd(manyOwners));

		expect(flag).toMatchObject({
			facts: { closed: 8, repos: 8, owners: 8, maxMinutesOpen: 10 },
		});
		expect(flag?.connections).toHaveLength(8);
	});

	it("does not depend on the order of the events", () => {
		expect(
			selfClosedFlagOf(openAndEnd(manyOwners).reverse()),
		).toBeDefined();
	});

	it("counts PRs opened and closed in the same second, newest first", () => {
		const events = openAndEnd(manyOwners, { minutesOpen: 0 }).reverse();

		expect(selfClosedFlagOf(events)).toBeDefined();
	});

	it("ignores PRs that stayed open longer", () => {
		expect(
			selfClosedFlagOf(openAndEnd(manyOwners, { minutesOpen: 11 })),
		).toBeUndefined();
	});

	it("ignores a few of them", () => {
		expect(
			selfClosedFlagOf(openAndEnd(manyOwners.slice(0, 4))),
		).toBeUndefined();
	});

	it("ignores many of them under one owner", () => {
		expect(selfClosedFlagOf(openAndEnd(oneOwner))).toBeUndefined();
	});

	it("ignores the account's own repos", () => {
		expect(selfClosedFlagOf(openAndEnd(ownRepos))).toBeUndefined();
	});

	it("ignores merged PRs", () => {
		expect(
			selfClosedFlagOf(openAndEnd(manyOwners, { ending: "merged" })),
		).toBeUndefined();
	});

	it("ignores PRs the account closed but did not open", () => {
		const closedOnly = openAndEnd(manyOwners).filter(
			(e) => e.payload?.action === "closed",
		);

		expect(selfClosedFlagOf(closedOnly)).toBeUndefined();
	});

	it("counts a PR that was reopened and closed again once", () => {
		const events = openAndEnd(manyOwners.slice(0, 4)).flatMap((e) =>
			e.payload?.action === "closed" ? [e, e] : [e],
		);

		expect(selfClosedFlagOf(events)).toBeUndefined();
	});
});

import { describe, expect, it } from "vitest";
import type { GitHubEvent } from "../src/providers/github";
import { event, reportGitHub, user } from "./utils/events";

type Review = { state: string; body?: string };

/** One review per PR, `secondsApart` apart, each on its own repo. */
function reviews(
	count: number,
	{ state, body }: Review,
	secondsApart = 5,
): GitHubEvent[] {
	return Array.from({ length: count }, (_, i) =>
		event(
			"PullRequestReviewEvent",
			new Date(Date.UTC(2026, 2, 10, 12, 0, i * secondsApart)).toISOString(),
			`owner-${i}/repo`,
			{
				action: "created",
				review: { state, body: body ?? null },
				pull_request: { number: i + 1 },
			},
		),
	);
}

/** Pushes to keep the account above the minimum events for analysis. */
const filler = Array.from({ length: 4 }, (_, i) =>
	event(
		"PushEvent",
		new Date(Date.UTC(2026, 2, 9, 9, i)).toISOString(),
		"user/project",
	),
);

function prSprayFlagOf(events: GitHubEvent[]) {
	return reportGitHub({ user: user(), events: [...events, ...filler] }).flags.find(
		(flag) =>
			flag.id === "pr-comment-spray-high" ||
			flag.id === "pr-comment-spray-extreme",
	);
}

describe("PR review spray", () => {
	it("flags written reviews on many PRs within minutes", () => {
		const flag = prSprayFlagOf(
			reviews(12, { state: "commented", body: "Looks good, one nit." }),
		);

		expect(flag?.id).toBe("pr-comment-spray-extreme");
	});

	it("flags change requests on many PRs, even without text", () => {
		const flag = prSprayFlagOf(reviews(8, { state: "changes_requested" }));

		expect(flag?.id).toBe("pr-comment-spray-high");
	});

	it("counts approvals that carry text", () => {
		const flag = prSprayFlagOf(
			reviews(8, { state: "approved", body: "Nice work!" }),
		);

		expect(flag?.id).toBe("pr-comment-spray-high");
	});

	it("flags written reviews on many PRs of one repo", () => {
		const flag = prSprayFlagOf(
			reviews(8, { state: "approved", body: "Checked, looks fine." }).map(
				(review) => ({ ...review, repo: { name: "nodejs/node" } }),
			),
		);

		expect(flag?.id).toBe("pr-comment-spray-high");
	});

	it("does not flag a developer reviewing a few PRs in a row", () => {
		const flag = prSprayFlagOf(
			reviews(5, { state: "commented", body: "A couple of questions." }, 20),
		);

		expect(flag).toBeUndefined();
	});

	it("does not flag bulk approvals with no text", () => {
		const flag = prSprayFlagOf(reviews(20, { state: "approved" }, 1));

		expect(flag).toBeUndefined();
	});

	it("counts a review and its inline comments on one PR once", () => {
		const at = (second: number) =>
			new Date(Date.UTC(2026, 2, 10, 12, 0, second)).toISOString();
		const onePR = { pull_request: { number: 1 } };
		const events = [
			...Array.from({ length: 10 }, (_, i) =>
				event("PullRequestReviewCommentEvent", at(i), "owner/repo", onePR),
			),
			event("PullRequestReviewEvent", at(11), "owner/repo", {
				...onePR,
				review: { state: "commented", body: null },
			}),
		];

		expect(prSprayFlagOf(events)).toBeUndefined();
	});

	it("does not flag reviews spread out over time", () => {
		const flag = prSprayFlagOf(
			reviews(12, { state: "commented", body: "LGTM" }, 60),
		);

		expect(flag).toBeUndefined();
	});
});

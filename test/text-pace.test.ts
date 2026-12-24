import { describe, expect, it } from "vitest";
import { fromGitHubEvent, type GitHubEvent } from "../src/providers/github";
import { event, reportGitHub, user } from "./utils/events";

const TOPICS = [
	"the parser drops trailing commas in nested arrays",
	"the cache key ignores the locale, so translations leak",
	"retry logic doubles the delay even after a success",
	"the CLI exits with zero when the config file is missing",
	"timezone offsets are applied twice for scheduled jobs",
	"the upload stream is never closed when the request aborts",
	"sorting is unstable for rows with equal priority",
	"the docs example uses an option that was removed in v3",
	"environment variables override flags, contrary to the docs",
	"empty search queries hit the database with a full scan",
	"the websocket reconnect loop never backs off",
	"error messages print the token in plain text",
];

const at = (seconds: number) =>
	new Date(Date.UTC(2026, 2, 10, 12, 0, 0) + seconds * 1000).toISOString();

/** A comment on its own issue, `secondsApart` after the previous one. */
function comments(
	count: number,
	{
		secondsApart = 3,
		text = (i: number) => `I looked into this: ${TOPICS[i]}. Here is a fix.`,
		issue = (i: number) => i + 1,
	} = {},
): GitHubEvent[] {
	return Array.from({ length: count }, (_, i) =>
		event("IssueCommentEvent", at(i * secondsApart), "owner/repo", {
			action: "created",
			issue: { number: issue(i), title: "Someone else's issue", body: "x" },
			comment: { body: text(i) },
		}),
	);
}

/** Pushes to keep the account above the minimum events for analysis. */
const filler = Array.from({ length: 10 }, (_, i) =>
	event("PushEvent", at(-86_400 + i * 60), "user/project"),
);

function textPaceFlagOf(events: GitHubEvent[]) {
	return reportGitHub({ user: user(), events: [...events, ...filler] }).flags.find(
		(flag) => flag.id === "text-pace-high" || flag.id === "text-pace-extreme",
	);
}

describe("text pace", () => {
	it("flags different texts in different threads seconds apart", () => {
		const flag = textPaceFlagOf(comments(5));

		expect(flag?.id).toBe("text-pace-high");
	});

	it("flags ten or more as generated", () => {
		const flag = textPaceFlagOf(comments(12, { secondsApart: 2 }));

		expect(flag?.id).toBe("text-pace-extreme");
	});

	it("counts comments, reviews and opened issues together", () => {
		const events = [
			...comments(2),
			event("PullRequestReviewEvent", at(7), "owner/repo", {
				review: { state: "approved", body: `Approved: ${TOPICS[5]}, fixed.` },
				pull_request: { number: 50 },
			}),
			event("PullRequestReviewCommentEvent", at(9), "owner/repo", {
				comment: { body: `Nit: ${TOPICS[6]}, please add a test.` },
				pull_request: { number: 51 },
			}),
			event("IssuesEvent", at(11), "other/repo", {
				action: "opened",
				issue: { number: 7, title: "Bug report", body: TOPICS[7] },
			}),
		];

		expect(textPaceFlagOf(events)?.id).toBe("text-pace-high");
	});

	it("does not flag one text pasted into many threads", () => {
		const flag = textPaceFlagOf(
			comments(12, {
				text: (i) =>
					`Closing as the website was rebuilt, see #${100 + i} for details.`,
			}),
		);

		expect(flag).toBeUndefined();
	});

	it("does not flag short commands", () => {
		const flag = textPaceFlagOf(
			comments(12, { text: (i) => `/retest ${TOPICS[i]?.slice(0, 20)}` }),
		);

		expect(flag).toBeUndefined();
	});

	it("does not flag many comments in one thread", () => {
		const flag = textPaceFlagOf(comments(12, { issue: () => 1 }));

		expect(flag).toBeUndefined();
	});

	it("does not flag a person replying in several threads", () => {
		const flag = textPaceFlagOf(comments(12, { secondsApart: 20 }));

		expect(flag).toBeUndefined();
	});
});

describe("text of GitHub events", () => {
	it("reads the comment, not the issue it was written on", () => {
		const e = fromGitHubEvent(
			event("IssueCommentEvent", at(0), "a/b", {
				issue: { number: 3, body: "Written by someone else" },
				comment: { body: "Written by the account" },
			}),
			"user",
		);

		expect(e.text).toBe("Written by the account");
		expect(e.issue?.number).toBe(3);
	});

	it("reads an issue only when the account opens it", () => {
		const issue = { number: 3, title: "Title", body: "Body" };
		const opened = fromGitHubEvent(
			event("IssuesEvent", at(0), "a/b", { action: "opened", issue }),
			"user",
		);
		const closed = fromGitHubEvent(
			event("IssuesEvent", at(0), "a/b", { action: "closed", issue }),
			"user",
		);

		expect(opened.text).toBe("Title\nBody");
		expect(closed.text).toBeUndefined();
	});
});

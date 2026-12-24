import type { AccountInput, ActivityEvent, ActivityEventType } from "../types";

/** GitHub never gives more events than this, and only goes back about 90 days. */
export const GITHUB_EVENT_CAP = 300;

/**
 * The parts of GET /users/{username} we read. Pass the whole response if you
 * have it: any other field is ignored.
 */
export type GitHubUser = {
	login: string;
	created_at: string;
	public_repos: number;
	/** GitHub sends `"Bot"` for GitHub App accounts. */
	type?: string | null;
	id?: number;
	name?: string | null;
	bio?: string | null;
	avatar_url?: string;
	html_url?: string;
	followers?: number;
	following?: number;
};

/**
 * The parts of a GET /users/{username}/events/public item we read. Pass the
 * whole event if you have it: any other field is ignored.
 */
export type GitHubEvent = {
	type: string | null;
	created_at: string | null;
	repo?: { name?: string };
	/** GitHub sends `type: "Bot"` here for GitHub App actors. */
	actor?: { login?: string; type?: string | null };
	payload?: {
		action?: string;
		ref_type?: string | null;
		ref?: string | null;
		issue?: {
			number?: number;
			title?: string;
			body?: string | null;
			performed_via_github_app?: { slug?: string } | null;
		};
		comment?: {
			body?: string | null;
			performed_via_github_app?: { slug?: string } | null;
		};
		review?: { body?: string | null; state?: string | null };
		discussion?: { title?: string; body?: string | null };
		pull_request?: {
			number?: number;
			body?: string | null;
			head?: { repo?: { url?: string } | null };
		};
	};
};

export type GitHubInput = {
	user: GitHubUser;
	events: GitHubEvent[];
};

const TYPES = new Map<string, ActivityEventType>([
	["PushEvent", "push"],
	["CreateEvent", "create"],
	["DeleteEvent", "delete"],
	["ForkEvent", "fork"],
	["WatchEvent", "star"],
	["IssuesEvent", "issue"],
	["IssueCommentEvent", "issue-comment"],
	["PullRequestEvent", "pull-request"],
	["PullRequestReviewEvent", "review"],
	["PullRequestReviewCommentEvent", "review-comment"],
	["PullRequestReviewThreadEvent", "review-thread"],
	["CommitCommentEvent", "commit-comment"],
	["ReleaseEvent", "release"],
	["MemberEvent", "member"],
	["PublicEvent", "public"],
	["GollumEvent", "wiki"],
	["DiscussionEvent", "discussion"],
	["SponsorshipEvent", "sponsorship"],
]);

function isBotType(type: string | null | undefined): boolean {
	return typeof type === "string" && type.toLowerCase() === "bot";
}

/**
 * The GitHub App that posted this event's issue or comment for the account.
 * GitHub names it in `performed_via_github_app`. A comment event also carries
 * its issue, which someone else may have opened, so only the comment's app
 * counts there. For issues, only opening one is posting it.
 */
function appSlugOf(event: GitHubEvent): string | undefined {
	const payload = event.payload;

	if (event.type === "IssueCommentEvent") {
		return payload?.comment?.performed_via_github_app?.slug ?? undefined;
	}

	const isOpenedIssue =
		event.type === "IssuesEvent" && payload?.action === "opened";
	if (isOpenedIssue) {
		return payload?.issue?.performed_via_github_app?.slug ?? undefined;
	}

	return undefined;
}

/** Join the parts of a text that are there, or nothing when none is. */
function joinText(...parts: (string | null | undefined)[]): string | undefined {
	const text = parts
		.map((part) => part?.trim())
		.filter(Boolean)
		.join("\n");

	return text || undefined;
}

/**
 * The text the account wrote in this event. A comment event also carries its
 * issue or PR, which someone else may have written, so only the comment
 * counts there. Issues and discussions count only when the account opens them.
 */
function textOf(event: GitHubEvent): string | undefined {
	const payload = event.payload;

	switch (event.type) {
		case "IssueCommentEvent":
		case "PullRequestReviewCommentEvent":
		case "CommitCommentEvent":
			return joinText(payload?.comment?.body);
		case "PullRequestReviewEvent":
			return joinText(payload?.review?.body);
		case "IssuesEvent":
			return payload?.action === "opened"
				? joinText(payload.issue?.title, payload.issue?.body)
				: undefined;
		case "DiscussionEvent":
			return payload?.action === "created"
				? joinText(payload.discussion?.title, payload.discussion?.body)
				: undefined;
		default:
			return undefined;
	}
}

/** Turn one GitHub event into the shape `classify` reads. */
export function fromGitHubEvent(
	event: GitHubEvent,
	login: string,
): ActivityEvent<GitHubEvent> {
	const type = event.type ?? "";
	const payload = event.payload;
	const pr = payload?.pull_request;
	const review = payload?.review;

	const headUrl = pr?.head?.repo?.url?.toLowerCase() ?? "";
	const isAuthor = headUrl.includes(`/repos/${login.toLowerCase()}/`);

	return {
		type: TYPES.get(type) ?? type,
		at: event.created_at ?? "",
		repo: event.repo?.name ?? "",
		action: payload?.action,
		ref: payload?.ref_type
			? { type: payload.ref_type, name: payload.ref ?? undefined }
			: undefined,
		issue: payload?.issue
			? { title: payload.issue.title, number: payload.issue.number }
			: undefined,
		pullRequest: pr ? { number: pr.number, isAuthor } : undefined,
		review: review
			? { state: review.state?.toLowerCase() ?? undefined }
			: undefined,
		text: textOf(event),
		actorIsApp: isBotType(event.actor?.type),
		viaApp: appSlugOf(event),
		source: event,
	};
}

/**
 * Turn GitHub API responses into the input `classify` takes.
 *
 * @example
 * classify(fromGitHub({ user, events }));
 */
export function fromGitHub({
	user,
	events,
}: GitHubInput): AccountInput<GitHubEvent> {
	return {
		account: {
			login: user.login,
			createdAt: user.created_at,
			publicRepos: user.public_repos,
			isApp: isBotType(user.type),
			id: user.id === undefined ? undefined : String(user.id),
			name: user.name,
			bio: user.bio,
			avatarUrl: user.avatar_url,
			url: user.html_url,
			followers: user.followers,
			following: user.following,
		},
		events: events.map((event) => fromGitHubEvent(event, user.login)),
		eventCap: GITHUB_EVENT_CAP,
	};
}

/**
 * True when GitHub says the account is a GitHub App: `type: "Bot"` on the user,
 * or on the actor of any of its events.
 */
export function isGitHubAppAccount(
	user: Pick<GitHubUser, "type">,
	events: readonly GitHubEvent[] = [],
): boolean {
	return (
		isBotType(user.type) || events.some((event) => isBotType(event.actor?.type))
	);
}

import { CONFIG } from "../config";
import { isOpenedPR, type TimedEvent, toTimeline } from "../events";
import { ownerOf } from "../repos";
import { minutesBetween } from "../time";
import type { ActivityEvent, Flag } from "../types";
import { type RampAnchor, rampPoints } from "../utils";

const SELF_CLOSED_RAMP: readonly RampAnchor[] = [
	[CONFIG.CLOSED_PR_SPAM_MIN, CONFIG.POINTS_CLOSED_PR_SPAM],
	[CONFIG.CLOSED_PR_VOLUME_HIGH, CONFIG.POINTS_CLOSED_PR_SPAM_HIGH],
	[CONFIG.CLOSED_PR_VOLUME_EXTREME, CONFIG.POINTS_CLOSED_PR_SPAM_EXTREME],
];

type SelfClosedPR = {
	opened: TimedEvent;
	closed: TimedEvent;
	minutesOpen: number;
};

function prKeyOf(event: ActivityEvent): string | undefined {
	const number = event.pullRequest?.number;

	return number === undefined ? undefined : `${event.repo}#${number}`;
}

/**
 * Pair each PR the account opened with the first time it closed that PR. The
 * events only hold what the account did, so seeing both means it did both. A
 * merge is not a close.
 *
 * Times are in whole seconds, so a script can open and close a PR at the same
 * time. Reading every opened PR first keeps the order of those two irrelevant.
 */
function selfClosedPRsOf(events: readonly ActivityEvent[]): SelfClosedPR[] {
	const timeline = toTimeline(events);
	const openedByPR = new Map<string, TimedEvent>();

	for (const entry of timeline) {
		const key = prKeyOf(entry.event);
		if (key !== undefined && isOpenedPR(entry.event)) {
			openedByPR.set(key, entry);
		}
	}

	const selfClosed = new Map<string, SelfClosedPR>();

	for (const entry of timeline) {
		const { event, time } = entry;
		const key = prKeyOf(event);
		const isClosed = event.type === "pull-request" && event.action === "closed";
		// A PR that is reopened and closed again counts once.
		if (key === undefined || !isClosed || selfClosed.has(key)) {
			continue;
		}

		const opened = openedByPR.get(key);
		if (opened && opened.time <= time) {
			const minutesOpen = minutesBetween(opened.time, time);
			selfClosed.set(key, { opened, closed: entry, minutesOpen });
		}
	}

	return [...selfClosed.values()];
}

/**
 * PRs the account opens on other people's repos and closes again within
 * minutes, over and over, across several projects. Closing your own PR now and
 * then is normal, and so is retrying a lot in one project, so it has to be
 * fast, repeated and spread out at the same time.
 */
export function detectSelfClosedSpam(
	externalEvents: ActivityEvent[],
	isEstablished: boolean,
): Flag[] {
	const minClosed = isEstablished
		? CONFIG.CLOSED_PR_SPAM_MIN_ESTABLISHED
		: CONFIG.CLOSED_PR_SPAM_MIN;

	const fastClosed = selfClosedPRsOf(externalEvents).filter(
		(pr) => pr.minutesOpen <= CONFIG.SELF_CLOSED_MAX_MINUTES,
	);
	const repos = new Set(fastClosed.map((pr) => pr.closed.event.repo));
	const owners = new Set([...repos].map((repo) => ownerOf(repo).toLowerCase()));

	const isPattern =
		fastClosed.length >= minClosed &&
		owners.size >= CONFIG.SELF_CLOSED_OWNER_SPREAD;
	if (!isPattern) {
		return [];
	}

	return [
		{
			id: "self-closed-spray",
			points: rampPoints(fastClosed.length, SELF_CLOSED_RAMP),
			group: "pr-outcome",
			amplifiable: true,
			facts: {
				closed: fastClosed.length,
				minClosed,
				repos: repos.size,
				owners: owners.size,
				maxMinutesOpen: CONFIG.SELF_CLOSED_MAX_MINUTES,
			},
			events: fastClosed.flatMap((pr) => [pr.opened.event, pr.closed.event]),
			connections: fastClosed.map((pr) => ({
				from: pr.opened.event,
				to: pr.closed.event,
			})),
		},
	];
}

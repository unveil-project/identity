import { CONFIG } from "../config";
import { type TimedEvent, toTimeline } from "../events";
import type { ActivityEvent, Flag } from "../types";
import { levelFor, type RampAnchor, rampPoints } from "../utils";

const LEVELS = [
	{ min: CONFIG.TEXT_PACE_HIGH, id: "text-pace-high" },
	{ min: CONFIG.TEXT_PACE_EXTREME, id: "text-pace-extreme" },
] as const;

const RAMP: readonly RampAnchor[] = [
	[CONFIG.TEXT_PACE_HIGH, CONFIG.POINTS_TEXT_PACE_HIGH],
	[CONFIG.TEXT_PACE_EXTREME, CONFIG.POINTS_TEXT_PACE_EXTREME],
];

/** How many leading characters of a text say which template it comes from. */
const TEMPLATE_PREFIX_LENGTH = 60;

type Written = TimedEvent & {
	text: string;
	thread: string;
	template: string;
};

type Burst = {
	texts: Written[];
	seconds: number;
};

/** The issue or PR a text was written in, or its repo when we cannot tell. */
function threadOf(event: ActivityEvent): string {
	const number = event.issue?.number ?? event.pullRequest?.number;
	if (number) {
		return `${event.repo}#${number}`;
	}

	return event.repo;
}

/**
 * The start of a text without its links, numbers and hashes. Copies of one
 * text with a different issue number or commit in it share this key.
 */
function templateOf(text: string): string {
	return text
		.toLowerCase()
		.replace(/https?:\/\/\S+/g, "")
		.replace(/[0-9a-f]{7,40}/g, "")
		.replace(/\d+/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, TEMPLATE_PREFIX_LENGTH);
}

function writtenTexts(events: ActivityEvent[]): Written[] {
	return toTimeline(events).flatMap((entry) => {
		const text = entry.event.text?.trim();
		if (!text || text.length < CONFIG.TEXT_PACE_MIN_CHARS) {
			return [];
		}

		return [
			{
				...entry,
				text,
				thread: threadOf(entry.event),
				template: templateOf(text),
			},
		];
	});
}

/**
 * The texts in a window that a person would have had to write one by one:
 * the first text in each thread, unless the same text was already posted.
 */
function distinctTexts(window: Written[]): Written[] {
	const threads = new Set<string>();
	const templates = new Set<string>();

	return window.filter((written) => {
		const isRepeat =
			threads.has(written.thread) || templates.has(written.template);
		threads.add(written.thread);
		templates.add(written.template);

		return !isRepeat;
	});
}

/** The window of a few seconds with the most different texts in it. */
function busiestBurst(texts: Written[]): Burst {
	const windowMs = CONFIG.TEXT_PACE_WINDOW_SECONDS * 1000;
	let busiest: Burst = { texts: [], seconds: 0 };
	let end = 0;

	for (let start = 0; start < texts.length; start++) {
		const first = texts[start];
		if (!first) {
			break;
		}

		end = Math.max(end, start);
		while (end + 1 < texts.length) {
			const next = texts[end + 1];
			if (!next || next.time - first.time > windowMs) {
				break;
			}
			end++;
		}

		const distinct = distinctTexts(texts.slice(start, end + 1));
		if (distinct.length > busiest.texts.length) {
			const last = distinct[distinct.length - 1] ?? first;
			busiest = { texts: distinct, seconds: (last.time - first.time) / 1000 };
		}
	}

	return busiest;
}

/**
 * Different texts in different threads, seconds apart. Writing a comment or a
 * review takes a person minutes, and even a fast one needs time to read the
 * thread and switch to the next. Many distinct texts within seconds were
 * generated and posted by a program.
 */
export function detectTextPace(events: ActivityEvent[]): Flag[] {
	const texts = writtenTexts(events);
	if (texts.length < CONFIG.TEXT_PACE_HIGH) {
		return [];
	}

	const burst = busiestBurst(texts);
	const count = burst.texts.length;
	const level = levelFor(count, LEVELS);
	if (!level) {
		return [];
	}

	return [
		{
			id: level.id,
			points: rampPoints(count, RAMP),
			group: "text-pace",
			amplifiable: true,
			facts: {
				texts: count,
				seconds: burst.seconds,
				characters: burst.texts.reduce(
					(total, written) => total + written.text.length,
					0,
				),
			},
			events: burst.texts.map((written) => written.event),
		},
	];
}

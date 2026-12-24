/*
 * Content protection for public course endpoints.
 *
 * Visitors who are not signed in only receive the "shape" of the course:
 * titles, situations and questions (needed for browsing and the exam
 * simulator). Model answers, grammar notes, vocabulary and essays are only
 * sent to signed-in learners. Signed-in learners are also rate limited so a
 * script cannot download the whole library over and over.
 */
import { HttpException, HttpStatus } from "@nestjs/common";
import type { RedisService } from "../common/redis.service";

type AnyRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is AnyRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function redactTopic(topic: AnyRecord): AnyRecord {
  return {
    ...topic,
    modelAnswer: null,
    extraInformation: null,
    conclusion: null,
    vocabulary: [],
    grammar: [],
    locked: true,
  };
}

function redactEssay(essay: AnyRecord): AnyRecord {
  return {
    ...essay,
    content: "",
    extraInformation: null,
    versions: Array.isArray(essay.versions)
      ? essay.versions.map((version) =>
          isRecord(version)
            ? {
                ...version,
                sections: Array.isArray(version.sections)
                  ? version.sections.map((section) =>
                      isRecord(section) ? { ...section, content: "" } : section,
                    )
                  : [],
              }
            : version,
        )
      : [],
    vocabulary: [],
    grammarNotes: [],
    locked: true,
  };
}

/**
 * Free preview for guests: the first topic of each speaking task and the
 * first Task 3 essay stay complete, so visitors can try one full lesson.
 * Everything else is redacted.
 */
export function speakingPreviewIds(payload: unknown): Set<string> {
  const ids = new Set<string>();
  const course = isRecord(payload) ? payload : {};
  for (const module of Array.isArray(course.modules) ? course.modules : []) {
    if (!isRecord(module) || !Array.isArray(module.tasks)) continue;
    for (const task of module.tasks) {
      if (!isRecord(task)) continue;
      const themes = Array.isArray(task.themes) ? task.themes : [];
      const firstTopic = themes
        .flatMap((theme) => (isRecord(theme) && Array.isArray(theme.topics) ? theme.topics : []))
        .find(isRecord);
      if (firstTopic && typeof firstTopic.id === "string") ids.add(firstTopic.id);
      const firstEssay = (Array.isArray(task.essays) ? task.essays : []).find(isRecord);
      if (firstEssay && typeof firstEssay.id === "string") ids.add(firstEssay.id);
    }
  }
  return ids;
}

const keep = (item: AnyRecord, preview: Set<string>) =>
  typeof item.id === "string" && preview.has(item.id);

/** Removes protected fields from the /speaking payload for guests. */
export function redactSpeakingForGuest<T>(payload: T): T & { locked: true } {
  const preview = speakingPreviewIds(payload);
  const course = payload as unknown as AnyRecord;
  const modules = Array.isArray(course.modules) ? course.modules : [];
  return {
    ...course,
    locked: true,
    modules: modules.map((module) => {
      if (!isRecord(module) || !Array.isArray(module.tasks)) return module;
      return {
        ...module,
        tasks: module.tasks.map((task) => {
          if (!isRecord(task)) return task;
          return {
            ...task,
            themes: Array.isArray(task.themes)
              ? task.themes.map((theme) =>
                  isRecord(theme) && Array.isArray(theme.topics)
                    ? {
                        ...theme,
                        topics: theme.topics.map((topic) =>
                          isRecord(topic) && !keep(topic, preview) ? redactTopic(topic) : topic,
                        ),
                      }
                    : theme,
                )
              : [],
            essays: Array.isArray(task.essays)
              ? task.essays.map((essay) =>
                  isRecord(essay) && !keep(essay, preview) ? redactEssay(essay) : essay,
                )
              : [],
          };
        }),
      };
    }),
  } as unknown as T & { locked: true };
}

/** Removes protected fields from the /library payload for guests. */
export function redactLibraryForGuest<T>(
  payload: T,
  preview: Set<string> = new Set(),
): T & { locked: true } {
  const library = payload as unknown as AnyRecord;
  const topicId = (item: unknown) =>
    isRecord(item) && isRecord(item.topic) && typeof item.topic.id === "string"
      ? item.topic.id
      : "";
  return {
    ...library,
    locked: true,
    topics: Array.isArray(library.topics)
      ? library.topics.map((topic) =>
          isRecord(topic) && !keep(topic, preview)
            ? { ...topic, modelAnswer: null, extraInformation: null, locked: true }
            : topic,
        )
      : [],
    vocabulary: Array.isArray(library.vocabulary)
      ? library.vocabulary.filter((item) => preview.has(topicId(item)))
      : [],
    grammar: Array.isArray(library.grammar)
      ? library.grammar.filter((item) => preview.has(topicId(item)))
      : [],
  } as unknown as T & { locked: true };
}

/**
 * Allows each signed-in learner a limited number of full-content downloads
 * per hour. Normal use (a few page loads) stays far below the limit.
 * If Redis is unavailable the request is allowed, so learners are never
 * locked out because of an infrastructure problem.
 */
export async function assertContentRateLimit(
  redis: RedisService,
  userId: string,
  endpoint: string,
  limit = Number(process.env.CONTENT_RATE_LIMIT_PER_HOUR ?? 60),
) {
  const key = `content-rate:${endpoint}:${userId}`;
  let count = 0;
  try {
    count = await redis.client.incr(key);
    if (count === 1) await redis.client.expire(key, 3600);
  } catch {
    return;
  }
  if (count > limit) {
    throw new HttpException(
      "Too many requests. Please wait a little and try again.",
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

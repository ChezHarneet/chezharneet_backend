import {
  Controller,
  Get,
  Inject,
  Param,
  UseGuards,
} from "@nestjs/common";
import { CurrentUser } from "../auth/current-user.decorator";
import { OptionalAuthGuard } from "../auth/optional-auth.guard";
import { RedisService } from "../common/redis.service";
import { CourseService } from "./course.service";
import {
  assertContentRateLimit,
  redactLibraryForGuest,
  redactSpeakingForGuest,
  speakingPreviewIds,
} from "./content-protection";

type AuthenticatedUser = { sub: string };

@Controller("courses") 
export class CourseController {
  constructor(
    @Inject(CourseService) private readonly courses: CourseService,
    @Inject(RedisService) private readonly redis: RedisService,
  ) {}

  @Get()
  list() {
    return this.courses.list();
  }

  @Get(":slug/library")
  @UseGuards(OptionalAuthGuard)
  async library(
    @Param("slug") slug: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    if (!user?.sub) {
      const [library, speaking] = await Promise.all([
        this.courses.library(slug),
        this.courses.speaking(slug),
      ]);
      return redactLibraryForGuest(library, speakingPreviewIds(speaking));
    }
    await assertContentRateLimit(this.redis, user.sub, "library");
    return this.courses.library(slug, user.sub);
  }

  @Get(":slug/structure")
  @UseGuards(OptionalAuthGuard)
  structure(
    @Param("slug") slug: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.courses.structure(slug, user?.sub);
  }

  @Get(":slug/speaking")
  @UseGuards(OptionalAuthGuard)
  async speaking(
    @Param("slug") slug: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    if (!user?.sub) {
      return redactSpeakingForGuest(await this.courses.speaking(slug));
    }
    await assertContentRateLimit(this.redis, user.sub, "speaking");
    return this.courses.speaking(slug, user.sub);
  }

  @Get(":slug/task-2")
  @UseGuards(OptionalAuthGuard)
  task2(
    @Param("slug") slug: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.courses.task2(slug, user?.sub);
  }

  @Get(":slug/task-2/:theme/:topic")
  @UseGuards(OptionalAuthGuard)
  async topicByTheme(
    @Param("slug") courseSlug: string,
    @Param("theme") theme: string,
    @Param("topic") topic: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const result = await this.courses.topic(topic, theme, user?.sub, courseSlug);
    if (user?.sub) return result;
    return {
      ...result,
      modelAnswer: null,
      extraInformation: null,
      conclusion: null,
      vocabulary: [],
      grammar: [],
      locked: true,
    };
  }

  @Get("topics/:slug")
  @UseGuards(OptionalAuthGuard)
  async topic(
    @Param("slug") slug: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const result = await this.courses.topic(slug, undefined, user?.sub);
    if (user?.sub) return result;
    return {
      ...result,
      modelAnswer: null,
      extraInformation: null,
      conclusion: null,
      vocabulary: [],
      grammar: [],
      locked: true,
    };
  }
}

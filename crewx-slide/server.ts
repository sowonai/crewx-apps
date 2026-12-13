import { CrewXApp, Tool } from "@crewx/sdk/app";
import { Service, schema } from "./lib/service.mjs";
export default class SlidesApp extends CrewXApp {
  static definition = {
    manifestVersion: 2,
    pluginId: "crewx-slide",
    definitionId: "crewx-slide",
    version: 1,
    name: "Slides",
    description: "Edit slides and import or export PPTX",
    entry: "ui/index.html",
    surfaces: ["inline", "panel"],
    size: { height: 720 },
    stateProjection: { allow: ["deckId", "slideId", "revision"] },
  } as const;
  errorState(_code, _detail, { state }) {
    return state;
  }
  mapError(error) {
    return {
      code: error.domain
        ? error.code
        : error instanceof SyntaxError
          ? "JSON_INVALID"
          : "EXECUTION_FAILED",
      detail: null,
      outcome: (error.domain || error instanceof SyntaxError
        ? "rejected"
        : "failed") as "rejected" | "failed",
    };
  }
  @Tool({
    name: "confirm_reload",
    description: "Reopen the saved deck after confirmation",
    capability: "crewx-slide.read",
    confirmation: "native",
    mutation: false,
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
    resultProjection: { allow: ["confirmed"] },
  })
  confirm_reload() {
    return { confirmed: true };
  }
  private async invoke(action, input) {
    const result = await new Service(this.workspaceRoot, this.context).run(
      action,
      input,
    );
    if (
      result.deckId &&
      result.revision &&
      ![
        "read_layout",
        "read_slide",
        "render_slide",
        "publish_view",
        "read_view",
        "render_view",
        "read_view_image",
        "video_status",
        "cancel_video",
        "reveal_video",
      ].includes(action)
    )
      this.setState({
        ...this.state,
        deckId: result.deckId,
        revision: result.revision,
      });
    return result;
  }

  @Tool({
    name: "publish_view",
    description:
      "Person only: publish temporary current screen, no save or image",
    capability: "crewx-slide.read",
    mutation: false,
    inputSchema: schema("publish_view"),
    resultProjection: {
      allow: ["source", "snapshotVersion", "ready", "nextIndex"],
    },
  })
  publish_view(input: any = {}) {
    return this.invoke("publish_view", input);
  }

  @Tool({
    name: "read_view",
    description:
      "Read current pinned view: layout tree (default), explicit map, or exact detail; no image",
    capability: "crewx-slide.read",
    mutation: false,
    inputSchema: schema("read_view"),
    resultProjection: {
      allow: [
        "source",
        "snapshotVersion",
        "deckId",
        "slideId",
        "dirty",
        "readKey",
        "chunks",
        "offset",
        "nextOffset",
        "hasMore",
        "size",
        "contentTruncated",
      ],
    },
  })
  read_view(input: any = {}) {
    return this.invoke("read_view", input);
  }

  @Tool({
    name: "render_view",
    description:
      "Optional image of pinned current view, including unsaved edits",
    capability: "crewx-slide.read",
    mutation: false,
    inputSchema: schema("render_view"),
    resultProjection: {
      allow: [
        "source",
        "snapshotVersion",
        "deckId",
        "slideId",
        "dirty",
        "revision",
        "deckRevision",
        "width",
        "height",
        "hash",
        "location",
        "size",
        "previewId",
        "warnings",
      ],
    },
  })
  render_view(input: any = {}) {
    return this.invoke("render_view", input);
  }

  @Tool({
    name: "read_view_image",
    description: "Read explicitly rendered current-view PNG pages",
    capability: "crewx-slide.read",
    mutation: false,
    inputSchema: schema("read_view_image"),
    resultProjection: {
      allow: [
        "metadata",
        "chunks",
        "offset",
        "nextOffset",
        "hasMore",
        "size",
        "contentTruncated",
      ],
    },
  })
  read_view_image(input: any = {}) {
    return this.invoke("read_view_image", input);
  }
  @Tool({
    name: "templates",
    description: "Slides templates",
    capability: "crewx-slide.read",
    mutation: false,
    inputSchema: schema("templates"),
    resultProjection: { allow: ["items"] },
  })
  templates(input: any = {}) {
    return this.invoke("templates", input);
  }
  @Tool({
    name: "list",
    description: "Slides list",
    capability: "crewx-slide.read",
    mutation: false,
    inputSchema: schema("list"),
    resultProjection: { allow: ["items"] },
  })
  list(input: any = {}) {
    return this.invoke("list", input);
  }
  @Tool({
    name: "create",
    description: "Slides create",
    capability: "crewx-slide.write",
    mutation: false,
    inputSchema: schema("create"),
    resultProjection: {
      allow: ["deckId", "revision", "version", "name", "slideIds"],
    },
  })
  create(input: any = {}) {
    return this.invoke("create", input);
  }
  @Tool({
    name: "load",
    description: "Slides load",
    capability: "crewx-slide.read",
    mutation: false,
    inputSchema: schema("load"),
    resultProjection: {
      allow: [
        "deckId",
        "revision",
        "version",
        "name",
        "slideIds",
        "chunks",
        "offset",
        "nextOffset",
        "hasMore",
        "size",
        "contentTruncated",
      ],
    },
  })
  load(input: any = {}) {
    return this.invoke("load", input);
  }
  @Tool({
    name: "read_layout",
    description:
      "Read saved slide element tree by default; explicit format map retains character map/Mermaid; no PNG; source=saved",
    capability: "crewx-slide.read",
    mutation: false,
    inputSchema: schema("read_layout"),
    resultProjection: {
      allow: [
        "deckId",
        "slideId",
        "revision",
        "version",
        "source",
        "format",
        "readKey",
        "contentHash",
        "deckRevision",
        "chunks",
        "offset",
        "nextOffset",
        "hasMore",
        "size",
        "contentTruncated",
      ],
    },
  })
  read_layout(input: any = {}) {
    return this.invoke("read_layout", input);
  }
  @Tool({
    name: "read_slide",
    description:
      "Saved slide read: format layout for element tree, map for character map, detail for exact selection; omitted format retains legacy compact/full",
    capability: "crewx-slide.read",
    mutation: false,
    inputSchema: schema("read_slide"),
    resultProjection: {
      allow: [
        "deckId",
        "slideId",
        "revision",
        "version",
        "source",
        "format",
        "readKey",
        "contentHash",
        "deckRevision",
        "chunks",
        "offset",
        "nextOffset",
        "hasMore",
        "size",
        "contentTruncated",
      ],
    },
  })
  read_slide(input: any = {}) {
    return this.invoke("read_slide", input);
  }
  @Tool({
    name: "patch_slide",
    description:
      "Patch saved slide; onScreen yes/no/unknown indicates whether this deck is displayed.",
    capability: "crewx-slide.write",
    mutation: false,
    inputSchema: schema("patch_slide"),
    resultProjection: {
      allow: [
        "deckId",
        "revision",
        "version",
        "name",
        "slideIds",
        "onScreen",
        "warning",
      ],
    },
  })
  patch_slide(input: any = {}) {
    return this.invoke("patch_slide", input);
  }

  @Tool({
    name: "set_slide_timing",
    description:
      "Set saved slide duration and/or entry motion with version and slide revision checks.",
    capability: "crewx-slide.write",
    mutation: false,
    inputSchema: schema("set_slide_timing"),
    resultProjection: {
      allow: [
        "deckId",
        "revision",
        "version",
        "name",
        "slideIds",
        "slideId",
        "durationMs",
        "motion",
        "onScreen",
        "warning",
      ],
    },
  })
  set_slide_timing(input: any = {}) {
    return this.invoke("set_slide_timing", input);
  }
  @Tool({
    name: "upload_begin",
    description: "Slides upload_begin",
    capability: "crewx-slide.write",
    mutation: false,
    inputSchema: schema("upload_begin"),
    resultProjection: { allow: ["uploadId"] },
  })
  upload_begin(input: any = {}) {
    return this.invoke("upload_begin", input);
  }
  @Tool({
    name: "upload_chunk",
    description: "Slides upload_chunk",
    capability: "crewx-slide.write",
    mutation: false,
    inputSchema: schema("upload_chunk"),
    resultProjection: { allow: ["uploadId", "nextIndex"] },
  })
  upload_chunk(input: any = {}) {
    return this.invoke("upload_chunk", input);
  }
  @Tool({
    name: "upload_commit",
    description: "Slides upload_commit",
    capability: "crewx-slide.write",
    mutation: false,
    inputSchema: schema("upload_commit"),
    resultProjection: {
      allow: [
        "deckId",
        "revision",
        "version",
        "name",
        "slideIds",
        "asset",
        "importReport",
        "reportHasMore",
        "originalLocation",
      ],
    },
  })
  upload_commit(input: any = {}) {
    return this.invoke("upload_commit", input);
  }
  @Tool({
    name: "upload_cancel",
    description: "Slides upload_cancel",
    capability: "crewx-slide.write",
    mutation: false,
    inputSchema: schema("upload_cancel"),
    resultProjection: { allow: ["cancelled"] },
  })
  upload_cancel(input: any = {}) {
    return this.invoke("upload_cancel", input);
  }
  @Tool({
    name: "read_asset",
    description: "Slides read_asset",
    capability: "crewx-slide.read",
    mutation: false,
    inputSchema: schema("read_asset"),
    resultProjection: {
      allow: [
        "asset",
        "chunks",
        "offset",
        "nextOffset",
        "hasMore",
        "size",
        "contentTruncated",
      ],
    },
  })
  read_asset(input: any = {}) {
    return this.invoke("read_asset", input);
  }
  @Tool({
    name: "export_pptx",
    description: "Slides export_pptx",
    capability: "crewx-slide.write",
    mutation: false,
    inputSchema: schema("export_pptx"),
    resultProjection: {
      allow: [
        "deckId",
        "revision",
        "version",
        "location",
        "size",
        "warnings",
        "exportId",
        "fileManager",
      ],
    },
  })
  export_pptx(input: any = {}) {
    return this.invoke("export_pptx", input);
  }
  @Tool({
    name: "reveal_export",
    description: "Show the saved PPTX in Finder or File Explorer",
    capability: "crewx-slide.read",
    mutation: false,
    confirmation: "none",
    inputSchema: schema("reveal_export"),
    resultProjection: { allow: ["opened", "fileManager", "location"] },
  })
  reveal_export(input: any = {}) {
    return this.invoke("reveal_export", input);
  }

  @Tool({
    name: "export_video",
    description:
      "Start or reuse a durable silent 1280x720 H.264 video export for a saved deck version.",
    capability: "crewx-slide.write",
    mutation: false,
    inputSchema: schema("export_video"),
    resultProjection: {
      allow: [
        "deckId",
        "jobId",
        "exportId",
        "state",
        "phase",
        "revision",
        "version",
        "framesDone",
        "framesTotal",
        "totalMs",
        "width",
        "height",
        "fps",
        "startedAt",
        "updatedAt",
        "elapsedMs",
        "maxFrameRenderMs",
        "errorCode",
        "location",
        "size",
      ],
    },
  })
  export_video(input: any = {}) {
    return this.invoke("export_video", input);
  }

  @Tool({
    name: "video_status",
    description:
      "Read the latest or specified saved video export status without changing App state.",
    capability: "crewx-slide.read",
    mutation: false,
    inputSchema: schema("video_status"),
    resultProjection: {
      allow: [
        "deckId",
        "jobId",
        "exportId",
        "state",
        "phase",
        "revision",
        "version",
        "framesDone",
        "framesTotal",
        "totalMs",
        "width",
        "height",
        "fps",
        "startedAt",
        "updatedAt",
        "elapsedMs",
        "upToDate",
        "maxFrameRenderMs",
        "errorCode",
        "location",
        "size",
      ],
    },
  })
  video_status(input: any = {}) {
    return this.invoke("video_status", input);
  }

  @Tool({
    name: "cancel_video",
    description: "Request durable cancellation of an incomplete video export.",
    capability: "crewx-slide.write",
    mutation: false,
    inputSchema: schema("cancel_video"),
    resultProjection: {
      allow: [
        "deckId",
        "jobId",
        "exportId",
        "state",
        "phase",
        "revision",
        "version",
        "framesDone",
        "framesTotal",
        "totalMs",
        "width",
        "height",
        "fps",
        "startedAt",
        "updatedAt",
        "elapsedMs",
        "maxFrameRenderMs",
        "errorCode",
        "location",
        "size",
      ],
    },
  })
  cancel_video(input: any = {}) {
    return this.invoke("cancel_video", input);
  }

  @Tool({
    name: "reveal_video",
    description: "Reveal a verified completed MP4 in Finder or Explorer.",
    capability: "crewx-slide.read",
    mutation: false,
    confirmation: "none",
    inputSchema: schema("reveal_video"),
    resultProjection: {
      allow: [
        "deckId",
        "exportId",
        "opened",
        "fileManager",
        "location",
        "size",
        "revision",
        "version",
      ],
    },
  })
  reveal_video(input: any = {}) {
    return this.invoke("reveal_video", input);
  }
  @Tool({
    name: "render_slide",
    description: "Slides render_slide",
    capability: "crewx-slide.write",
    mutation: false,
    inputSchema: schema("render_slide"),
    resultProjection: {
      allow: [
        "source",
        "previewId",
        "deckId",
        "slideId",
        "revision",
        "deckRevision",
        "width",
        "height",
        "hash",
        "location",
        "size",
        "warnings",
      ],
    },
  })
  render_slide(input: any = {}) {
    return this.invoke("render_slide", input);
  }
  @Tool({
    name: "read_preview",
    description: "Slides read_preview",
    capability: "crewx-slide.read",
    mutation: false,
    inputSchema: schema("read_preview"),
    resultProjection: {
      allow: [
        "metadata",
        "chunks",
        "offset",
        "nextOffset",
        "hasMore",
        "size",
        "contentTruncated",
      ],
    },
  })
  read_preview(input: any = {}) {
    return this.invoke("read_preview", input);
  }
}

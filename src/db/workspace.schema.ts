import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const workflows = sqliteTable(
    "workflows",
    {
        id: integer("id").primaryKey({ autoIncrement: true }),
        name: text("name").notNull(),
        description: text("description"),
        flow: text("flow").notNull(), // JSON string
        executable: text("executable"), // executable workflow JSON string
        cover: text("cover"),
        createdAt: integer("created_at", { mode: "timestamp" })
            .defaultNow()
            .notNull(),
        updatedAt: integer("updated_at", { mode: "timestamp" })
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
        deleted: integer("deleted", { mode: "boolean" })
            .default(false)
            .notNull(),
    },
    (t) => [index("workflows_deleted_idx").on(t.deleted)],
);

/**
 * A workflow published as an App: a frozen snapshot that link holders fill in
 * and run without seeing the canvas. One App per workflow; republishing
 * replaces the snapshot and keeps the link.
 */
export const apps = sqliteTable("apps", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    workflowId: integer("workflow_id")
        .notNull()
        .unique()
        .references(() => workflows.id, { onDelete: "cascade" }),
    // Share-link token (`/app/<token>`). Rotating it revokes the old link.
    token: text("token").notNull().unique(),
    name: text("name").notNull(),
    description: text("description"),
    cover: text("cover"), // file key
    snapshot: text("snapshot").notNull(), // AppSnapshot JSON
    // Hash of the workflow `flow` it was published from ("workflow changed").
    sourceHash: text("source_hash").notNull(),
    status: text("status").notNull().default("live"), // live | offline
    maxRuns: integer("max_runs"), // null = unlimited
    runCount: integer("run_count").default(0).notNull(),
    publishedAt: integer("published_at", { mode: "timestamp" })
        .defaultNow()
        .notNull(),
    createdAt: integer("created_at", { mode: "timestamp" })
        .defaultNow()
        .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" })
        .defaultNow()
        .$onUpdate(() => new Date())
        .notNull(),
});

export const tasks = sqliteTable(
    "tasks",
    {
        id: text("id").primaryKey(),
        workflowId: integer("workflow_id").references(() => workflows.id, {
            onDelete: "set null",
        }),
        // App run: the App it ran through; such runs belong to the link
        // holder, never to the author's history or materials.
        // No FK: deleting an App keeps its runs, still owned by no author.
        appId: integer("app_id"),
        // Executable this task runs instead of its workflow's (App runs: the
        // snapshot with the run's inputs baked in).
        executable: text("executable"),
        nodeId: text("node_id").notNull(),
        feature: text("feature").notNull(),
        pluginId: text("plugin_id").notNull().default(""),
        // Selected model for router-style plugins; null = plugin default
        model: text("model"),
        // Advanced parameters (JSON object, plugin's TONGFLOW_SLOT_PARAMS keys);
        // null = plugin defaults
        params: text("params"),
        prompt: text("prompt").notNull(), // JSON string (business fields only)
        status: text("status").notNull().default("pending"),
        progress: integer("progress").default(0).notNull(),
        result: text("result"), // JSON string
        error: text("error"),
        createdAt: integer("created_at", { mode: "timestamp" })
            .defaultNow()
            .notNull(),
        updatedAt: integer("updated_at", { mode: "timestamp" })
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
    },
    (t) => [
        index("tasks_status_idx").on(t.status),
        index("tasks_created_idx").on(t.createdAt),
        index("tasks_app_id_idx").on(t.appId),
    ],
);

export const materials = sqliteTable(
    "materials",
    {
        id: integer("id").primaryKey({ autoIncrement: true }),
        taskId: text("task_id"),
        workflowId: integer("workflow_id").references(() => workflows.id, {
            onDelete: "set null",
        }),
        name: text("name").notNull(),
        type: text("type").notNull(),
        content: text("content").notNull(), // JSON string
        thumbnail: text("thumbnail"),
        isFavorite: integer("is_favorite", { mode: "boolean" })
            .default(false)
            .notNull(),
        isCover: integer("is_cover", { mode: "boolean" })
            .default(false)
            .notNull(),
        createdAt: integer("created_at", { mode: "timestamp" })
            .defaultNow()
            .notNull(),
        updatedAt: integer("updated_at", { mode: "timestamp" })
            .defaultNow()
            .$onUpdate(() => new Date())
            .notNull(),
        deleted: integer("deleted", { mode: "boolean" })
            .default(false)
            .notNull(),
    },
    (t) => [
        index("materials_deleted_idx").on(t.deleted),
        index("materials_type_deleted_idx").on(t.type, t.deleted),
        index("materials_task_id_idx").on(t.taskId),
        index("materials_workflow_id_idx").on(t.workflowId),
    ],
);

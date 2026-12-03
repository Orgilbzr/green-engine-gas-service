import { sql } from "drizzle-orm";
import { pgTable, serial, integer, text, boolean, timestamp, jsonb, unique, check, index, foreignKey } from "drizzle-orm/pg-core";
import { bookings } from "./schema";

export const serviceCatalog = pgTable("service_catalog", {
  id: serial("id").primaryKey(),
  serviceKind: text("service_kind").$type<"oil" | "egr">().notNull(),
  name: text("name").notNull(),
  price: integer("price").notNull(),
  durationMinutes: integer("duration_minutes"),
  active: boolean("active").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  unique().on(t.serviceKind,t.name), unique().on(t.id,t.serviceKind),
  check("service_catalog_kind_check",sql`${t.serviceKind} in ('oil','egr')`),
  check("service_catalog_name_check",sql`length(btrim(${t.name})) between 1 and 200`),
  check("service_catalog_price_check",sql`${t.price} > 0`),
  check("service_catalog_duration_minutes_check",sql`${t.durationMinutes} between 1 and 1440`),
]);

export const bookingServices = pgTable("booking_services", {
  id: serial("id").primaryKey(),
  bookingId: integer("booking_id").notNull().references(()=>bookings.id,{onDelete:"restrict"}),
  serviceKind: text("service_kind").$type<"lpg"|"oil"|"egr">().notNull(),
  catalogId: integer("catalog_id"),
  legacyProductId: integer("legacy_product_id"),
  nameSnapshot: text("name_snapshot").notNull(),
  priceSnapshot: integer("price_snapshot").notNull(),
  listPriceSnapshot: integer("list_price_snapshot"),
  discountPercent: integer("discount_percent").notNull().default(0),
  workStatus: text("work_status").$type<"pending"|"in_progress"|"completed"|"cancelled">().notNull().default("pending"),
  details: jsonb("details").$type<Record<string,unknown>>().notNull().default({}),
  workSteps: jsonb("work_steps").$type<Record<string,{at:string;by:{id:number|null;name:string;role:string}}>>().notNull().default({}),
  completedAt: timestamp("completed_at",{withTimezone:true}),
  completedBy: jsonb("completed_by").$type<{id:number|null;name:string;role:string}>(),
  createdAt: timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[
  unique().on(t.bookingId,t.serviceKind),
  foreignKey({columns:[t.catalogId,t.serviceKind],foreignColumns:[serviceCatalog.id,serviceCatalog.serviceKind]}).onDelete("restrict"),
  index("booking_services_kind_status_idx").on(t.serviceKind,t.workStatus),
  index("booking_services_catalog_idx").on(t.catalogId),
  check("booking_services_kind_check",sql`${t.serviceKind} in ('lpg','oil','egr')`),
  check("booking_services_name_check",sql`length(btrim(${t.nameSnapshot})) between 1 and 200`),
  check("booking_services_price_check",sql`${t.priceSnapshot} > 0`),
  check("booking_services_discount_check",sql`${t.discountPercent} between 0 and 99 and ((${t.listPriceSnapshot} is null and ${t.discountPercent}=0) or (${t.listPriceSnapshot} is not null and ${t.listPriceSnapshot}>0 and ${t.priceSnapshot} = ${t.listPriceSnapshot} - round(${t.listPriceSnapshot}::numeric * ${t.discountPercent}/100)))`),
  check("booking_services_status_check",sql`${t.workStatus} in ('pending','in_progress','completed','cancelled')`),
  check("booking_services_details_check",sql`jsonb_typeof(${t.details}) = 'object'`),
  check("booking_services_actor_check",sql`${t.completedBy} is null or jsonb_typeof(${t.completedBy}) = 'object'`),
  check("booking_services_catalog_check",sql`(${t.serviceKind} = 'lpg' and ${t.catalogId} is null) or (${t.serviceKind} in ('oil','egr') and ${t.catalogId} is not null and ${t.legacyProductId} is null)`),
  check("booking_services_completion_check",sql`(${t.workStatus} = 'completed' and ${t.completedAt} is not null and ${t.completedBy} is not null) or (${t.workStatus} <> 'completed' and ${t.completedAt} is null and ${t.completedBy} is null)`),
]);

export const serviceBranchCapacity = pgTable("service_branch_capacity", {
  id: serial("id").primaryKey(),
  branch: text("branch").notNull(),
  serviceKind: text("service_kind").$type<"oil"|"egr">().notNull(),
  dailyLimit: integer("daily_limit").notNull(),
},t=>[
  unique().on(t.branch,t.serviceKind),
  check("service_branch_capacity_branch_check",sql`${t.branch} in ('16-ын салбар','Нарны замын салбар','3-р салбар')`),
  check("service_branch_capacity_kind_check",sql`${t.serviceKind} in ('oil','egr')`),
  check("service_branch_capacity_limit_check",sql`${t.dailyLimit} between 0 and 100`),
]);

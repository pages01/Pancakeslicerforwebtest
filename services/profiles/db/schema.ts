import { sqliteTable, text, integer, primaryKey, index } from 'drizzle-orm/sqlite-core';

export const profiles = sqliteTable('profiles', {
  id: text().primaryKey(), name: text().notNull(), host: text(), connector: text(), printerIp: text('printer_ip')
});
export const devices = sqliteTable('devices', {
  profile: text().notNull(), id: text().notNull(), session: text().notNull(),
  label: text().notNull(), seen: integer().notNull(), slicer: integer().notNull(),
  printer: integer().notNull(), native: integer().notNull()
}, t => [primaryKey({columns:[t.profile,t.id]})]);
export const signals = sqliteTable('signals', {
  id:integer().primaryKey({autoIncrement:true}), profile:text().notNull(),
  recipient:text().notNull(), session:text().notNull(), sender:text().notNull(),
  sent:integer().notNull(), payload:text().notNull()
}, t => [index('inbox').on(t.profile,t.recipient,t.session,t.id),index('expiry').on(t.sent)]);

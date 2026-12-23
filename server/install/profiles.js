import { sql } from 'drizzle-orm';
import { db } from 'kempo/server/sdk.js';

/*
  The things kempo cannot do from the schema: indexes. kempo builds this extension's tables from their column definitions and does not
  read the indexes declared beside them, so without this a username would not be unique and a guest's row would be found by scanning.

  Idempotent, like everything else in an install. It looks before it creates rather than using IF NOT EXISTS alone, because Postgres
  answers that with a notice on every run.
*/
export default async () => {
  const present = async table => new Set((await db.execute(sql`SELECT indexname FROM pg_indexes WHERE tablename = ${table}`)).map(row => row.indexname));

  const profile = await present('kempoProfile');

  // This is what makes a username unique, however many people ask for it at once, so if it cannot be made the install fails
  if(!profile.has('kempoProfileUsernameLower')){
    await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS "kempoProfileUsernameLower" ON "kempoProfile" ("usernameLower")`);
  }
  if(!profile.has('kempoProfileByGuest')){
    await db.execute(sql`CREATE INDEX IF NOT EXISTS "kempoProfileByGuest" ON "kempoProfile" ("guestSessionId")`);
  }
  // Search is by the start of a name; a plain index cannot serve a LIKE 'abc%' in most database collations, this one can
  if(!profile.has('kempoProfileUsernamePrefix')){
    await db.execute(sql`CREATE INDEX IF NOT EXISTS "kempoProfileUsernamePrefix" ON "kempoProfile" ("usernameLower" text_pattern_ops)`);
  }
};

import { sql } from 'drizzle-orm';
import { db } from 'kempo/server/sdk.js';

/*
  What kempo cannot do from the schema for the profile groups part: indexes. kempo builds the tables from their column definitions and
  does not read the indexes declared beside them, and these are what make a slug unique and a person appear once in a profile group,
  however many people ask at the same moment, so if one cannot be made the install fails.

  Idempotent, like everything else in an install: it looks before it creates, because Postgres answers IF NOT EXISTS with a notice on
  every run.
*/
const INDEXES = {
  kempoProfileGroup: [
    ['kempoProfileGroupSlug', 'CREATE UNIQUE INDEX IF NOT EXISTS "kempoProfileGroupSlug" ON "kempoProfileGroup" ("slug")'],
    ['kempoProfileGroupByOwner', 'CREATE INDEX IF NOT EXISTS "kempoProfileGroupByOwner" ON "kempoProfileGroup" ("ownerId")'],
  ],
  kempoProfileGroupMember: [
    ['kempoProfileGroupMemberOnce', 'CREATE UNIQUE INDEX IF NOT EXISTS "kempoProfileGroupMemberOnce" ON "kempoProfileGroupMember" ("profileGroupId", "userId")'],
    ['kempoProfileGroupMemberByUser', 'CREATE INDEX IF NOT EXISTS "kempoProfileGroupMemberByUser" ON "kempoProfileGroupMember" ("userId")'],
  ],
  kempoProfileGroupOldSlug: [
    ['kempoProfileGroupOldSlugByGroup', 'CREATE INDEX IF NOT EXISTS "kempoProfileGroupOldSlugByGroup" ON "kempoProfileGroupOldSlug" ("profileGroupId")'],
  ],
};

export default async () => {
  for(const [table, indexes] of Object.entries(INDEXES)){
    const present = new Set((await db.execute(sql`SELECT indexname FROM pg_indexes WHERE tablename = ${table}`)).map(row => row.indexname));
    for(const [name, statement] of indexes){
      if(!present.has(name)) await db.execute(sql.raw(statement));
    }
  }
};

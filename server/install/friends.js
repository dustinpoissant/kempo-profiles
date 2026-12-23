import { sql } from 'drizzle-orm';
import { db } from 'kempo/server/sdk.js';

/*
  The things kempo cannot do from the schema: the indexes of the friends tables (kempo builds the tables from their columns and does not
  read the indexes declared beside them). Without the unique ones a pair of people could end up with two rows, and a block with two.

  Idempotent, like everything else in an install: it looks before it creates, because Postgres answers CREATE INDEX IF NOT EXISTS with a
  notice on every run.
*/
const INDEXES = [
  ['kempoFriendship', 'kempoFriendshipPair', 'CREATE UNIQUE INDEX IF NOT EXISTS "kempoFriendshipPair" ON "kempoFriendship" ("userLow", "userHigh")'],
  ['kempoFriendship', 'kempoFriendshipByHigh', 'CREATE INDEX IF NOT EXISTS "kempoFriendshipByHigh" ON "kempoFriendship" ("userHigh")'],
  ['kempoBlock', 'kempoBlockPair', 'CREATE UNIQUE INDEX IF NOT EXISTS "kempoBlockPair" ON "kempoBlock" ("blockerId", "blockedId")'],
  ['kempoBlock', 'kempoBlockByBlocked', 'CREATE INDEX IF NOT EXISTS "kempoBlockByBlocked" ON "kempoBlock" ("blockedId")'],
  ['kempoFriendRequestLog', 'kempoFriendRequestLogBySender', 'CREATE INDEX IF NOT EXISTS "kempoFriendRequestLogBySender" ON "kempoFriendRequestLog" ("senderId", "createdAt")'],
];

export default async () => {
  const present = new Map();
  const has = async (table, name) => {
    if(!present.has(table)) present.set(table, new Set((await db.execute(sql`SELECT indexname FROM pg_indexes WHERE tablename = ${table}`)).map(row => row.indexname)));
    return present.get(table).has(name);
  };

  for(const [table, name, statement] of INDEXES){
    if(await has(table, name)) continue;
    await db.execute(sql.raw(statement));
  }
};

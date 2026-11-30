import type { SupabaseClient } from '@supabase/supabase-js';

async function listAllObjectsUnderPrefix(
  client: SupabaseClient,
  bucket: string,
  prefix: string
): Promise<string[]> {
  const collected: string[] = [];
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, '');
  let offset = 0;
  const limit = 100;

  while (true) {
    const { data, error } = await client.storage.from(bucket).list(cleanPrefix, {
      limit,
      offset,
      sortBy: { column: 'name', order: 'asc' },
    });

    if (error) {
      throw new Error(`Failed to list objects in ${bucket}: ${error.message}`);
    }

    const entries = data ?? [];
    for (const entry of entries) {
      if (!entry.name) continue;
      const fullPath = cleanPrefix ? `${cleanPrefix}/${entry.name}` : entry.name;
      if (entry.id === null) {
        const nested = await listAllObjectsUnderPrefix(client, bucket, fullPath);
        collected.push(...nested);
      } else {
        collected.push(fullPath);
      }
    }

    if (entries.length < limit) {
      break;
    }
    offset += limit;
  }

  return collected;
}

export async function purgeSupabaseBucketPrefix(
  client: SupabaseClient,
  bucket: string,
  userId: string,
  knownPaths: string[] = []
): Promise<void> {
  const listedPaths = await listAllObjectsUnderPrefix(client, bucket, userId);
  const allPaths = Array.from(
    new Set(
      [...knownPaths, ...listedPaths]
        .map((p) => p.trim())
        .filter((p) => p.length > 0 && (p === userId || p.startsWith(`${userId}/`)))
    )
  );

  for (let i = 0; i < allPaths.length; i += 100) {
    const batch = allPaths.slice(i, i + 100);
    const { error } = await client.storage.from(bucket).remove(batch);
    if (error) {
      throw new Error(`Failed to remove storage objects from ${bucket}: ${error.message}`);
    }
  }

  const remaining = await listAllObjectsUnderPrefix(client, bucket, userId);
  if (remaining.length > 0) {
    throw new Error(`Storage cleanup incomplete in ${bucket}: ${remaining.length} object(s) remain.`);
  }
}

/*
 * Adds (or replaces) the bucket lifecycle rule that expires agent chat images never sent:
 * objects under `<alias>/agent_chat_images/` still tagged `state=pending` go after 1 day. The
 * chat route retags an image `state=sent` once its message is accepted. Every other rule of the
 * bucket is left as it is.
 *
 * Needs `s3:GetLifecycleConfiguration` and `s3:PutLifecycleConfiguration` on the bucket.
 *
 * Run from this folder (reads the repo's `.env`: AWS_REGION, AWS_ACCESS_KEY_ID,
 * AWS_SECRET_ACCESS_KEY, AWS_S3_FILES_BUCKET_NAME):
 *   bun agent_images_lifecycle.ts            # dry run: prints the current and the new rules
 *   bun agent_images_lifecycle.ts --apply    # writes the new configuration
 */
import {
  GetBucketLifecycleConfigurationCommand,
  PutBucketLifecycleConfigurationCommand,
  type PutBucketLifecycleConfigurationCommandInput,
  type TransitionDefaultMinimumObjectSize,
  S3Client,
  type LifecycleRule
} from '@aws-sdk/client-s3';
import chalk from 'chalk';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import { AGENT_IMAGE_PREFIX } from '~/agents/image_attachments';
import { PROJECT_S3_ALIAS } from '~/constants';

dotenv.config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)) });

const RULE_ID = `${PROJECT_S3_ALIAS}-agent-chat-images-pending`;

const pendingImagesRule: LifecycleRule = {
  ID: RULE_ID,
  Status: 'Enabled',
  Filter: {
    And: {
      Prefix: AGENT_IMAGE_PREFIX,
      Tags: [{ Key: 'state', Value: 'pending' }]
    }
  },
  Expiration: { Days: 1 }
};

const requireEnv = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

/** The bucket has no lifecycle configuration yet (treated as no rules). */
const no_lifecycle_schema = z.object({ name: z.literal('NoSuchLifecycleConfiguration') });

async function main() {
  const apply = process.argv.includes('--apply');
  const bucket = requireEnv('AWS_S3_FILES_BUCKET_NAME');
  const s3 = new S3Client({
    region: requireEnv('AWS_REGION'),
    credentials: {
      accessKeyId: requireEnv('AWS_ACCESS_KEY_ID'),
      secretAccessKey: requireEnv('AWS_SECRET_ACCESS_KEY')
    }
  });

  let current: LifecycleRule[] = [];
  // The bucket-wide transition size: written back unchanged, since leaving it out resets it.
  let transitionMinSize: TransitionDefaultMinimumObjectSize | undefined;
  try {
    const result = await s3.send(new GetBucketLifecycleConfigurationCommand({ Bucket: bucket }));
    current = result.Rules ?? [];
    transitionMinSize = result.TransitionDefaultMinimumObjectSize;
  } catch (error) {
    if (!no_lifecycle_schema.safeParse(error).success) throw error;
  }

  const next = [...current.filter((rule) => rule.ID !== RULE_ID), pendingImagesRule];

  console.log(chalk.bold(`Bucket ${bucket}`));
  console.log(
    chalk.dim(`Transition default minimum object size: ${transitionMinSize ?? '(not set)'}`)
  );
  console.log(chalk.dim('Current lifecycle rules:'));
  console.log(JSON.stringify(current, null, 2));
  console.log(chalk.dim('New lifecycle rules:'));
  console.log(JSON.stringify(next, null, 2));

  if (!apply) {
    console.log(chalk.yellow('Dry run: nothing written. Pass --apply to write these rules.'));
    return;
  }
  const input: PutBucketLifecycleConfigurationCommandInput = {
    Bucket: bucket,
    LifecycleConfiguration: { Rules: next }
  };
  if (transitionMinSize) input.TransitionDefaultMinimumObjectSize = transitionMinSize;
  await s3.send(new PutBucketLifecycleConfigurationCommand(input));
  console.log(chalk.green(`Wrote ${next.length} lifecycle rule(s), including ${RULE_ID}.`));
}

await main();

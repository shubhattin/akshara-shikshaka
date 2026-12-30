import { Layer, ManagedRuntime } from 'effect';
import { AppConfig } from './config';
import { Database, DatabaseHttp } from './database';
import { RedisClient } from './redis';
import { ObjectStorage } from './storage';
import { AiProvider } from './ai';
import { OpenAiBatchClient } from './openai_batch';
import { ImageProcessor } from './image';
import { BackgroundWork } from './background';
import { QStashPublisher } from './qstash';
import { DictClient } from './dict';

const InfrastructureLayer = Layer.mergeAll(ImageProcessor.Live, BackgroundWork.Live);

const ConfigDependentLayer = Layer.mergeAll(
  // db pool is released on scope end of the layer; HTTP is stateless so both clients are fine
  DatabaseHttp.Live,
  Database.Live,
  RedisClient.Live,
  ObjectStorage.Live,
  AiProvider.Live,
  OpenAiBatchClient.Live,
  QStashPublisher.Live,
  DictClient.Live.pipe(Layer.provide(RedisClient.Live))
).pipe(Layer.provide(AppConfig.Live));

// the layers are cached and so do not run on every call to the effect
// and are executed lazily when needed
export const AppLayer = Layer.mergeAll(InfrastructureLayer, ConfigDependentLayer, AppConfig.Live);

export const appRuntime = ManagedRuntime.make(AppLayer);

export type AppRuntime = typeof appRuntime;

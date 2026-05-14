import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';

const MODELS_DIR = join(process.cwd(), 'assets', 'models');

const FILES = [
  // BlazeFace (face detector)
  {
    dir: 'blazeface',
    url: 'https://tfhub.dev/tensorflow/tfjs-model/blazeface/1/default/1/model.json',
    name: 'model.json',
  },
  {
    dir: 'blazeface',
    url: 'https://tfhub.dev/tensorflow/tfjs-model/blazeface/1/default/1/group1-shard1of1.bin',
    name: 'group1-shard1of1.bin',
  },
  // MobileNet v2 alpha 0.5 (face embeddings)
  {
    dir: 'mobilenet',
    url: 'https://storage.googleapis.com/tfjs-models/savedmodel/mobilenet_v2_050_224/model.json',
    name: 'model.json',
  },
  {
    dir: 'mobilenet',
    url: 'https://storage.googleapis.com/tfjs-models/savedmodel/mobilenet_v2_050_224/group1-shard1of2.bin',
    name: 'group1-shard1of2.bin',
  },
  {
    dir: 'mobilenet',
    url: 'https://storage.googleapis.com/tfjs-models/savedmodel/mobilenet_v2_050_224/group1-shard2of2.bin',
    name: 'group1-shard2of2.bin',
  },
];

for (const file of FILES) {
  const dir = join(MODELS_DIR, file.dir);
  await mkdir(dir, { recursive: true });

  const dest = join(dir, file.name);
  console.log(`Downloading ${file.url}`);

  const res = await fetch(file.url);
  if (!res.ok) {
    console.error(`  FAILED ${res.status} ${res.statusText}`);
    continue;
  }

  const buffer = await res.arrayBuffer();
  await writeFile(dest, Buffer.from(buffer));
  console.log(`  Saved → assets/models/${file.dir}/${file.name}`);
}

console.log('\nDone. Models saved to assets/models/');
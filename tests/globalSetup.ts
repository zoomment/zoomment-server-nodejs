import mongoose from 'mongoose';

const TEST_DB = 'zoomment_test_node';
const URI = `mongodb://localhost:27017/${TEST_DB}`;

// Only ever drops the dedicated test database
const dropTestDb = async () => {
  const conn = await mongoose.createConnection(URI).asPromise();
  if (conn.name !== TEST_DB) {
    throw new Error(`Refusing to drop unexpected database ${conn.name}`);
  }
  await conn.dropDatabase();
  await conn.close();
};

export async function setup() {
  await dropTestDb();
}

export async function teardown() {
  await dropTestDb();
}

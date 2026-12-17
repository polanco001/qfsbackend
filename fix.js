// Usage: node fix.js
// One-off maintenance: mark all users verified and clear stale verification codes.
// (Password resets should be done with: node resetPassword.js <email> <newPassword>)
const mongoose = require('mongoose');
const dotenv = require('dotenv');
dotenv.config();

async function fix() {
  await mongoose.connect(process.env.MONGO_URI);
  console.log('Connected to MongoDB');

  const db = mongoose.connection.db;

  const r1 = await db.collection('users').updateMany({}, { $set: { verified: true } });
  console.log(`Set verified:true for ${r1.modifiedCount} users`);

  const r2 = await db.collection('emailverifications').deleteMany({});
  console.log(`Cleared ${r2.deletedCount} verification codes`);

  await mongoose.disconnect();
}

fix().catch((err) => { console.error(err); process.exit(1); });

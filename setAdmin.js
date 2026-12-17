// Usage: node setAdmin.js <email>
const mongoose = require('mongoose');
const dotenv = require('dotenv');
dotenv.config();
const User = require('./models/User');

async function setAdmin() {
  const email = process.argv[2];
  if (!email) {
    console.error('Usage: node setAdmin.js <email>');
    process.exit(1);
  }
  await mongoose.connect(process.env.MONGO_URI);
  try {
    const result = await User.updateOne({ email }, { $set: { role: 'admin' } });
    console.log(result.matchedCount ? `Admin role set for ${email}` : 'User not found');
  } finally {
    await mongoose.disconnect();
  }
}
setAdmin().catch((err) => { console.error(err); process.exit(1); });

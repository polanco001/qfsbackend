// Usage: node addBalance.js <email> <amount>
const mongoose = require('mongoose');
const dotenv = require('dotenv');
dotenv.config();
const User = require('./models/User');

async function addBalance() {
  const email = process.argv[2];
  const amount = parseFloat(process.argv[3]);
  if (!email || !Number.isFinite(amount) || amount === 0) {
    console.error('Usage: node addBalance.js <email> <amount>');
    process.exit(1);
  }
  await mongoose.connect(process.env.MONGO_URI);
  try {
    const result = await User.updateOne({ email }, { $inc: { balance: amount } });
    console.log(result.matchedCount ? `Balance adjusted by ${amount} for ${email}` : 'User not found');
  } finally {
    await mongoose.disconnect();
  }
}

addBalance().catch((err) => { console.error(err); process.exit(1); });

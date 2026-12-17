// Usage: node getUserBalance.js [email]
const mongoose = require('mongoose');
const dotenv = require('dotenv');
dotenv.config();
const User = require('./models/User');

async function getBalance() {
  const email = process.argv[2];
  await mongoose.connect(process.env.MONGO_URI);
  try {
    if (email) {
      const user = await User.findOne({ email }).select('email balance');
      console.log(user || 'User not found');
    } else {
      const users = await User.find().select('email balance');
      console.log(users);
    }
  } finally {
    await mongoose.disconnect();
  }
}

getBalance().catch((err) => { console.error(err); process.exit(1); });

const mongoose = require('mongoose');

const paymentCardSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  cardholderName: {
    type: String,
    required: true,
    trim: true,
    maxlength: 80
  },
  brand: {
    type: String,
    enum: ['visa', 'mastercard', 'amex', 'discover', 'other'],
    default: 'other'
  },
  last4: {
    type: String,
    required: true,
    match: /^\d{4}$/
  },
  expiryMonth: {
    type: Number,
    required: true,
    min: 1,
    max: 12
  },
  expiryYear: {
    type: Number,
    required: true
  },
  cardType: {
    type: String,
    enum: ['credit', 'debit'],
    required: true
  },
  nickname: {
    type: String,
    default: '',
    trim: true,
    maxlength: 30
  },
  billingAddress: {
    type: String,
    default: '',
    trim: true,
    maxlength: 120
  },
  billingCity: {
    type: String,
    default: '',
    trim: true,
    maxlength: 60
  },
  billingState: {
    type: String,
    default: '',
    trim: true,
    maxlength: 60
  },
  billingZip: {
    type: String,
    default: '',
    trim: true,
    maxlength: 10
  },
  billingCountry: {
    type: String,
    default: '',
    trim: true,
    maxlength: 60
  },
  isDefault: {
    type: Boolean,
    default: false
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

module.exports = mongoose.model('PaymentCard', paymentCardSchema);

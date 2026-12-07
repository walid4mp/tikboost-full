const { Prisma } = require('@prisma/client');

const REQUIRED_FIELDS = {
  Campaign: ['targetGender', 'targetCountry'],
  DeviceToken: ['userId', 'token', 'lastSeenAt'],
  // TIKBOZ v1.6
  User: ['gender', 'countryCode', 'referralAdjustTotal', 'referralAdjustReward', 'vipPlanKey'],
  PointLog: ['idempotencyKey', 'balanceBefore', 'actorId', 'kind', 'batchId'],
  Purchase: ['providerRef', 'refundedAt', 'refundShortfall'],
  PointBatch: ['idempotencyKey', 'status'],
  EmailLog: ['purpose', 'status', 'errorCode'],
  ReferralAdjustment: ['delta', 'countBefore', 'countAfter', 'idempotencyKey'],
  PaymentEvent: ['provider', 'eventId'],
  VipRewardClaim: ['userId', 'kind', 'dayKey'],
  AppRelease: ['version', 'build'],
  // TIKBOZ v1.7 (wheels)
  WheelPrize: ['vipDays', 'discountPct', 'stockTotal', 'stockUsed', 'maxWinners', 'winnersCount', 'isOffer', 'deletedAt', 'audience'],
  ReferralWheelPrize: ['vipDays', 'discountPct', 'stockTotal', 'stockUsed', 'maxWinners', 'winnersCount', 'isOffer', 'deletedAt', 'audience'],
  SpinLog: ['prizeType', 'rewardId', 'source', 'creditId'],
  ReferralSpin: ['prizeType', 'rewardId', 'creditId'],
  WheelReward: ['wheel', 'spinId', 'prizeType', 'status', 'idempotencyKey', 'vipUntilAfter'],
  WheelSpinCredit: ['wheel', 'quantity', 'usedCount', 'source', 'idempotencyKey'],
};

function main() {
  const models = new Map(
    Prisma.dmmf.datamodel.models.map((model) => [
      model.name,
      new Set(model.fields.map((field) => field.name)),
    ]),
  );

  const missing = [];
  for (const [modelName, fields] of Object.entries(REQUIRED_FIELDS)) {
    const knownFields = models.get(modelName);
    if (!knownFields) {
      missing.push(`${modelName} model missing from generated Prisma client`);
      continue;
    }

    for (const field of fields) {
      if (!knownFields.has(field)) {
        missing.push(`${modelName}.${field}`);
      }
    }
  }

  if (missing.length) {
    console.error('Prisma client is out of sync with the schema. Missing:', missing.join(', '));
    console.error('Run: npx prisma generate --schema=prisma/schema.prisma');
    process.exit(1);
  }

  console.log(
    `Prisma client verified for profile/audience fields (client ${Prisma.prismaVersion.client}).`,
  );
}

main();

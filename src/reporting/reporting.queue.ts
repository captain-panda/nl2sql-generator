import { BullModule } from '@nestjs/bullmq';

import { REPORT_QUEUE_NAME } from '@common/constants';

export const ReportingQueue = BullModule.registerQueue({
  name: REPORT_QUEUE_NAME,
});

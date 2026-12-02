import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { computeDefectMetrics, PROFIT_FORMULA_VERSION } from '../src/domain/flow.ts';
import { prisma } from '../src/db.ts';
import {
  api,
  createApp,
  login,
  resetDb,
  seedBase,
  type ApiCaller,
  type Fixtures,
} from './helpers.ts';

describe('R09F 不合格率与超阈纯函数口径', () => {
  it('严格大于阈值判定：恰好等于 20% 不超阈，超过 20% 标超阈，零检验量拒绝', () => {
    expect(computeDefectMetrics(100, 0, 20)).toEqual({
      defectRatePercent: '0.00',
      exceedsThreshold: false,
      thresholdPercent: 20,
    });
    expect(computeDefectMetrics(100, 20, 20)).toEqual({
      defectRatePercent: '20.00',
      exceedsThreshold: false,
      thresholdPercent: 20,
    });
    expect(computeDefectMetrics(100, 21, 20)).toEqual({
      defectRatePercent: '21.00',
      exceedsThreshold: true,
      thresholdPercent: 20,
    });
    expect(() => computeDefectMetrics(0, 0, 20)).toThrow();
  });
});

describe('R03F / R09F / R15F 增强能力集成测试', () => {
  let app: FastifyInstance;
  let fixtures: Fixtures;
  let admin: ApiCaller;
  let logistics: ApiCaller;
  let production: ApiCaller;
  let qc: ApiCaller;

  beforeAll(async () => {
    app = await createApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDb();
    fixtures = await seedBase();
    admin = api(app, await login(app, 'admin'));
    logistics = api(app, await login(app, 'logistics'));
    production = api(app, await login(app, 'production'));
    qc = api(app, await login(app, 'qc'));
  });

  it('R03F：外部单号建单、按外部单号检索、负责人下拉接口与筛选', async () => {
    const ownersRes = await logistics('GET', '/api/v1/orders/owners');
    expect(ownersRes.status).toBe(200);
    expect(ownersRes.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: fixtures.users.admin, displayName: '管理员', active: true }),
      ]),
    );

    const createRes = await admin('POST', '/api/v1/orders', {
      customerId: fixtures.customerId,
      externalOrderNo: 'PO-EXT-2026-8899',
      ownerId: fixtures.users.admin,
      dueDate: '2026-12-30',
      items: [{ productName: '定制阀门', spec: 'DN80', quantity: 50, unitPrice: '20.00' }],
    });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data.externalOrderNo).toBe('PO-EXT-2026-8899');
    expect(createRes.body.data.ownerId).toBe(fixtures.users.admin);

    const searchByExt = await admin('GET', '/api/v1/orders?keyword=8899');
    expect(searchByExt.status).toBe(200);
    expect(searchByExt.body.data).toHaveLength(1);
    expect(searchByExt.body.data[0].externalOrderNo).toBe('PO-EXT-2026-8899');

    const filterByOwner = await admin('GET', `/api/v1/orders?ownerId=${fixtures.users.admin}`);
    expect(filterByOwner.status).toBe(200);
    expect(filterByOwner.body.data).toHaveLength(1);
  });

  it('R09F：不合格必填原因码、阈值边界（20% 不超阈 / 25% 超阈）与报废必填原因', async () => {
    const order = await admin('POST', '/api/v1/orders', {
      customerId: fixtures.customerId,
      dueDate: '2026-12-30',
      items: [{ productName: '轴承座', spec: 'M12', quantity: 100, unitPrice: '10.00' }],
    });
    const orderId = order.body.data.id as string;

    const po = await admin('POST', `/api/v1/orders/${orderId}/purchase`, {
      supplierId: fixtures.supplierId,
      partId: fixtures.partId,
      quantity: 100,
      unitPrice: '2.00',
    });
    await logistics('POST', `/api/v1/purchases/${po.body.data.flow.purchase.id}/arrivals`, {
      quantity: 100,
    });
    const prod = await admin('POST', `/api/v1/orders/${orderId}/productions`, {
      departmentId: fixtures.departments.PROD,
      employeeId: fixtures.employeeId,
      processName: '机加工',
      quantity: 100,
      unitPrice: '1.00',
    });
    const prodId = prod.body.data.flow.production.id as string;
    await production('POST', `/api/v1/productions/${prodId}/feedback`, { quantity: 100 });
    await admin('POST', `/api/v1/orders/${orderId}/qc-dispatch`);

    // 有不合格量但未传原因码 -> 拒绝
    const missingReason = await qc('POST', `/api/v1/productions/${prodId}/qc-records`, {
      inspectedQty: 50,
      qualifiedQty: 40,
      unqualifiedQty: 10,
    });
    expect(missingReason.status).toBe(422);
    expect(missingReason.body.error?.code).toBe('QC_DEFECT_REASON_REQUIRED');

    // 第一批：10 / 50 = 20.00%，恰好等于阈值 20%，不标超阈
    const atThreshold = await qc('POST', `/api/v1/productions/${prodId}/qc-records`, {
      inspectedQty: 50,
      qualifiedQty: 40,
      unqualifiedQty: 10,
      defectReasonCode: 'SURFACE_DEFECT',
      defectReasonNote: '轻微划痕',
    });
    expect(atThreshold.status).toBe(201);
    expect(atThreshold.body.data.flow.qc.defectRatePercent).toBe('20.00');
    expect(atThreshold.body.data.flow.qc.exceedsThreshold).toBe(false);
    expect(atThreshold.body.data.flow.qc.defectReasonCode).toBe('SURFACE_DEFECT');

    // 判报废不填原因 -> 拒绝
    const qcId1 = atThreshold.body.data.flow.qc.id as string;
    const scrapNoReason = await admin('POST', `/api/v1/qc-records/${qcId1}/decision`, {
      decision: 'SCRAP',
    });
    expect(scrapNoReason.status).toBe(422);
    expect(scrapNoReason.body.error?.code).toBe('QC_SCRAP_REASON_REQUIRED');

    // 填原因后判报废成功
    const scrapOk = await admin('POST', `/api/v1/qc-records/${qcId1}/decision`, {
      decision: 'SCRAP',
      reason: '划痕过深无法抛光',
    });
    expect(scrapOk.status).toBe(201);
    expect(scrapOk.body.data.flow.qc.decision.reason).toBe('划痕过深无法抛光');

    // 第二批：15 / 50 = 30.00% > 20%，标超阈且生成预警通知
    const overThreshold = await qc('POST', `/api/v1/productions/${prodId}/qc-records`, {
      inspectedQty: 50,
      qualifiedQty: 35,
      unqualifiedQty: 15,
      defectReasonCode: 'DIMENSION_ERROR',
    });
    expect(overThreshold.status).toBe(201);
    expect(overThreshold.body.data.flow.qc.defectRatePercent).toBe('30.00');
    expect(overThreshold.body.data.flow.qc.exceedsThreshold).toBe(true);

    const alertNotice = await prisma.notification.findFirst({
      where: { orderId, title: { contains: '超阈预警' } },
    });
    expect(alertNotice).not.toBeNull();
  });

  it('R15F：利润快照随建单/采购/生产反馈/撤销反馈递增版本，非管理员禁止读取快照历史', async () => {
    // v1：建单（销售 100 * 12.50 = 1250.00）
    const order = await admin('POST', '/api/v1/orders', {
      customerId: fixtures.customerId,
      dueDate: '2026-12-30',
      items: [{ productName: '法兰盘', spec: 'DN50', quantity: 100, unitPrice: '12.50' }],
    });
    const orderId = order.body.data.id as string;
    expect(order.body.data.flow.profit).toMatchObject({
      sales: '1250.00',
      profit: '1250.00',
      formulaVersion: PROFIT_FORMULA_VERSION,
      snapshotVersion: 1,
    });

    // 非管理员禁止查快照历史
    const forbidden = await logistics('GET', `/api/v1/orders/${orderId}/profit-snapshots`);
    expect(forbidden.status).toBe(403);

    // v2：采购（120 * 2.10 = 252.00）
    const po = await admin('POST', `/api/v1/orders/${orderId}/purchase`, {
      supplierId: fixtures.supplierId,
      partId: fixtures.partId,
      quantity: 120,
      unitPrice: '2.10',
    });
    expect(po.body.data.flow.profit).toMatchObject({
      purchaseCost: '252.00',
      profit: '998.00',
      snapshotVersion: 2,
    });

    await logistics('POST', `/api/v1/purchases/${po.body.data.flow.purchase.id}/arrivals`, {
      quantity: 120,
    });
    const prod = await admin('POST', `/api/v1/orders/${orderId}/productions`, {
      departmentId: fixtures.departments.PROD,
      employeeId: fixtures.employeeId,
      processName: '车削',
      quantity: 100,
      unitPrice: '1.20',
    });
    const prodId = prod.body.data.flow.production.id as string;

    // v3：生产反馈（100 * 1.20 = 120.00 -> 利润 878.00，毛利率 70.24%）
    const fb = await production('POST', `/api/v1/productions/${prodId}/feedback`, { quantity: 100 });
    expect(fb.status).toBe(201);
    const feedbackId = fb.body.data.flow.production.feedback.id as string;

    // v4：撤销生产反馈（生产成本归 0 -> 利润回到 998.00）
    const undo = await production('POST', `/api/v1/feedbacks/${feedbackId}/undo`, {});
    expect(undo.status).toBe(200);

    const history = await admin('GET', `/api/v1/orders/${orderId}/profit-snapshots`);
    expect(history.status).toBe(200);
    expect(history.body.data).toHaveLength(4);
    expect(history.body.data.map((row: { version: number; triggerEvent: string; profit: string }) => ({
      version: row.version,
      triggerEvent: row.triggerEvent,
      profit: row.profit,
    }))).toEqual([
      { version: 4, triggerEvent: 'FEEDBACK_UNDONE', profit: '998.00' },
      { version: 3, triggerEvent: 'PRODUCTION_FEEDBACK', profit: '878.00' },
      { version: 2, triggerEvent: 'PURCHASE_CREATED', profit: '998.00' },
      { version: 1, triggerEvent: 'ORDER_CREATED', profit: '1250.00' },
    ]);
  });

  it('R15F 边界（P1-1）：极端负毛利订单创建采购单不触发 numeric 溢出，利润快照正常落库', async () => {
    // 销售 10 * 1.00 = 10.00，采购 100 * 200.00 = 20000.00 -> 毛利率 -199900.00%
    const order = await admin('POST', '/api/v1/orders', {
      customerId: fixtures.customerId,
      dueDate: '2026-12-30',
      items: [{ productName: '极小额样品', spec: 'S-1', quantity: 10, unitPrice: '1.00' }],
    });
    expect(order.status).toBe(201);
    const orderId = order.body.data.id as string;

    const po = await admin('POST', `/api/v1/orders/${orderId}/purchase`, {
      supplierId: fixtures.supplierId,
      partId: fixtures.partId,
      quantity: 100,
      unitPrice: '200.00',
    });
    expect(po.status).toBe(201);
    expect(po.body.data.flow.profit.marginPercent).toBe('-199900.00');

    const history = await admin('GET', `/api/v1/orders/${orderId}/profit-snapshots`);
    expect(history.status).toBe(200);
    expect(history.body.data[0].marginPercent).toBe('-199900.00');
  });

  it('R03F 边界（P1-2）：建单指定不存在/已停用/非管理员 ownerId 返回 422 OWNER_INVALID', async () => {
    const missing = await admin('POST', '/api/v1/orders', {
      customerId: fixtures.customerId,
      dueDate: '2026-12-30',
      ownerId: '00000000-0000-4000-8000-000000000000',
      items: [{ productName: '负责人校验件', spec: 'O-1', quantity: 1, unitPrice: '10.00' }],
    });
    expect(missing.status).toBe(422);
    expect(missing.body.error?.code).toBe('OWNER_INVALID');

    const logisticsUser = await prisma.adminUser.findUniqueOrThrow({ where: { username: 'logistics' } });
    const nonAdmin = await admin('POST', '/api/v1/orders', {
      customerId: fixtures.customerId,
      dueDate: '2026-12-30',
      ownerId: logisticsUser.id,
      items: [{ productName: '负责人校验件', spec: 'O-2', quantity: 1, unitPrice: '10.00' }],
    });
    expect(nonAdmin.status).toBe(422);
    expect(nonAdmin.body.error?.code).toBe('OWNER_INVALID');
  });

  it('R09F 待办数量（P1-5）：待决策返回当前未决策检验量，返工复检返回待复检返工量', async () => {
    const order = await admin('POST', '/api/v1/orders', {
      customerId: fixtures.customerId,
      dueDate: '2026-12-30',
      items: [{ productName: '复检待办件', spec: 'T-1', quantity: 100, unitPrice: '10.00' }],
    });
    const orderId = order.body.data.id as string;
    const po = await admin('POST', `/api/v1/orders/${orderId}/purchase`, {
      supplierId: fixtures.supplierId,
      partId: fixtures.partId,
      quantity: 100,
      unitPrice: '3.00',
    });
    await logistics('POST', `/api/v1/purchases/${po.body.data.flow.purchase.id}/arrivals`, { quantity: 100 });
    const prod = await admin('POST', `/api/v1/orders/${orderId}/productions`, {
      departmentId: fixtures.departments.PROD,
      employeeId: fixtures.employeeId,
      processName: '车削',
      quantity: 100,
      unitPrice: '1.00',
    });
    const prodId = prod.body.data.flow.production.id as string;
    await production('POST', `/api/v1/productions/${prodId}/feedback`, { quantity: 100 });
    await admin('POST', `/api/v1/orders/${orderId}/qc-dispatch`);

    // 分批首检 40（不合格 10），管理员待办 qc-decision 应为 40
    const qc1 = await qc('POST', `/api/v1/productions/${prodId}/qc-records`, {
      inspectedQty: 40,
      qualifiedQty: 30,
      unqualifiedQty: 10,
      defectReasonCode: 'SURFACE_DEFECT',
    });
    expect(qc1.status).toBe(201);
    const adminTasks = await admin('GET', '/api/v1/tasks');
    const decTask = adminTasks.body.data.find((t: { id: string }) => t.id === orderId);
    expect(decTask).toMatchObject({ action: 'qc-decision', taskQty: 40 });

    const qc1Id = qc1.body.data.flow.qc.id as string;
    await admin('POST', `/api/v1/qc-records/${qc1Id}/decision`, { decision: 'REWORK' });

    // 剩余未首检 60 + 待复检返工 10 = 70
    const qcTasks1 = await qc('GET', '/api/v1/tasks');
    const entryTask1 = qcTasks1.body.data.find((t: { id: string }) => t.id === orderId);
    expect(entryTask1).toMatchObject({ action: 'qc-entry', taskQty: 70 });

    // 完成剩余首检 60 并 PASS
    const qc2 = await qc('POST', `/api/v1/productions/${prodId}/qc-records`, {
      inspectedQty: 60,
      qualifiedQty: 60,
      unqualifiedQty: 0,
    });
    expect(qc2.status).toBe(201);
    await admin('POST', `/api/v1/qc-records/${qc2.body.data.flow.qc.id}/decision`, { decision: 'PASS' });

    // 首检已满 100，此时待办 qc-entry 必须返回待复检返工量 10，而不是 0
    const qcTasks2 = await qc('GET', '/api/v1/tasks');
    const entryTask2 = qcTasks2.body.data.find((t: { id: string }) => t.id === orderId);
    expect(entryTask2).toMatchObject({ action: 'qc-entry', taskQty: 10 });
  });
});

import { prisma } from '../../database/prisma.js';
import type { Payment, Prisma } from '../../generated/prisma/client.js';
import type Stripe from 'stripe';
import { employeeOrdersRepository } from '../orders/orders.repository.js';

export const stripeRepository = {
  transaction: employeeOrdersRepository.writeTransaction,
  async lockOrder(id: number, tx: Prisma.TransactionClient) {
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id} FOR UPDATE`;
    return tx.fuelOrder.findUnique({
      where: { id },
      include: { payments: { orderBy: { id: 'desc' } } },
    });
  },
  attempt(key: string) {
    return prisma.payment.findUnique({ where: { attemptKey: key } });
  },
  station(id: number, tx: Prisma.TransactionClient) {
    return tx.station.findUnique({ where: { id } });
  },
  pump(id: number, tx: Prisma.TransactionClient) {
    return tx.pump.findUnique({ where: { id } });
  },
  eventSeen(id: string, tx: Prisma.TransactionClient) {
    return tx.stripeEvent.findUnique({ where: { id } });
  },
  recordEvent(
    event: { id: string; type: string },
    paymentId: number,
    tx: Prisma.TransactionClient,
  ) {
    return tx.stripeEvent.create({ data: { ...event, paymentId } });
  },
  retire(
    id: number,
    sessionId: string | undefined,
    tx: Prisma.TransactionClient,
  ) {
    return tx.payment.update({
      where: { id },
      data: {
        status: 'EXPIRED',
        checkoutUrl: null,
        ...(sessionId ? { checkoutSessionId: sessionId } : {}),
      },
    });
  },
  setStatus(
    id: number,
    status: 'FAILED' | 'EXPIRED',
    sessionId: string,
    tx: Prisma.TransactionClient,
  ) {
    return tx.payment.update({
      where: { id },
      data: { status, checkoutSessionId: sessionId },
    });
  },
  async confirm(
    payment: Payment,
    sessionId: string,
    intent: string,
    tx: Prisma.TransactionClient,
  ) {
    await tx.payment.update({
      where: { id: payment.id },
      data: {
        checkoutSessionId: sessionId,
        paymentIntentId: intent,
        status: 'PAID',
        capturedMinor: payment.amountMinor,
        confirmedAt: new Date(),
      },
    });
    await tx.fuelOrder.update({
      where: { id: payment.orderId },
      data: { status: 'PENDING' },
    });
    await tx.orderEvent.create({
      data: {
        orderId: payment.orderId,
        actorType: 'STRIPE',
        fromStatus: 'AWAITING_PAYMENT',
        toStatus: 'PENDING',
        note: 'Sandbox payment confirmed',
      },
    });
  },
  async createAttempt(
    snapshot: { orderId: number; currency: string; amountMinor: number },
    attemptKey: string,
    params: Stripe.Checkout.SessionCreateParams,
    tx: Prisma.TransactionClient,
  ) {
    await tx.fuelOrder.update({
      where: { id: snapshot.orderId },
      data: { paymentMethod: 'CARD' },
    });
    return tx.payment.create({
      data: {
        ...snapshot,
        method: 'CARD',
        provider: 'STRIPE',
        status: 'PENDING',
        attemptKey,
        checkoutExpiresAt: new Date(params.expires_at! * 1000),
        checkoutRequest: params as Prisma.InputJsonValue,
      },
    });
  },
  async attach(
    id: number,
    session: { id: string; url: string | null },
    tx: Prisma.TransactionClient,
  ) {
    return tx.payment.update({
      where: { id },
      data: { checkoutSessionId: session.id, checkoutUrl: session.url },
    });
  },
};

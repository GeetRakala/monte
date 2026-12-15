//! Schema-compiled direct Avro decoder for Perpl `ArchivedOrderEvent`.
//!
//! Compiles each file's writer schema once into flat field op lists and
//! pre-resolved enum/skip tables, decoding directly from decompressed Avro
//! block bytes without serde `visit_map` field-name matching. Any unrecognized
//! schema layout returns `None` from `compile` and falls back to `serde`.

use super::replay::{
    ArchivedClearing, ArchivedMakerFill, ArchivedOrder, ArchivedOrderEvent, ArchivedOrderId,
    ArchivedOrderRequest, ArchivedPayload, ArchivedSide,
};
use crate::avro_decode::{
    CompiledSchema, DecodeError, DecodeResult, Hex, Node, SkipOp, UnscaledDecimal, compile_skip,
    enum_index_out_of_range, read_bytes, read_long, read_str, skip_op, take,
    union_index_out_of_range,
};
use serde::de::IgnoredAny;

#[derive(Clone, Copy)]
enum NullableKind {
    Direct,
    Union { null_idx: i64 },
}

fn compile_nullable(
    plan: &[Node],
    node: usize,
    check: impl Fn(&Node) -> bool,
) -> Option<NullableKind> {
    if check(&plan[node]) {
        return Some(NullableKind::Direct);
    }
    if let Node::Union(branches) = &plan[node]
        && branches.len() == 2
    {
        if matches!(plan[branches[0]], Node::Null) && check(&plan[branches[1]]) {
            return Some(NullableKind::Union { null_idx: 0 });
        }
        if matches!(plan[branches[1]], Node::Null) && check(&plan[branches[0]]) {
            return Some(NullableKind::Union { null_idx: 1 });
        }
    }
    None
}

#[inline(always)]
fn read_nullable<T>(
    kind: NullableKind,
    input: &mut &[u8],
    read: impl FnOnce(&mut &[u8]) -> DecodeResult<T>,
) -> DecodeResult<Option<T>> {
    match kind {
        NullableKind::Direct => Ok(Some(read(input)?)),
        NullableKind::Union { null_idx } => {
            let idx = read_long(input)?;
            if idx == null_idx {
                Ok(None)
            } else if idx == 1 - null_idx {
                Ok(Some(read(input)?))
            } else {
                Err(union_index_out_of_range(idx))
            }
        }
    }
}

#[inline(always)]
fn read_u64(input: &mut &[u8]) -> DecodeResult<u64> {
    let value = read_long(input)?;
    u64::try_from(value).map_err(|_| DecodeError::new(format!("negative u64 value {value}")))
}

#[derive(Clone, Copy)]
enum BytesKind {
    Bytes,
    Fixed(usize),
}

fn compile_bytes_kind(node: &Node) -> Option<BytesKind> {
    match *node {
        Node::Bytes => Some(BytesKind::Bytes),
        Node::Fixed(size) => Some(BytesKind::Fixed(size)),
        _ => None,
    }
}

#[inline(always)]
fn read_raw_bytes<'a>(kind: BytesKind, input: &mut &'a [u8]) -> DecodeResult<&'a [u8]> {
    match kind {
        BytesKind::Bytes => read_bytes(input),
        BytesKind::Fixed(size) => take(input, size),
    }
}

#[derive(Clone)]
struct SideMap(Vec<Option<ArchivedSide>>);

impl SideMap {
    fn compile(plan: &[Node], node: usize) -> Option<Self> {
        let Node::Enum(symbols) = &plan[node] else {
            return None;
        };
        let mapped = symbols
            .iter()
            .map(|s| match s.as_str() {
                "Buy" => Some(ArchivedSide::Buy),
                "Sell" => Some(ArchivedSide::Sell),
                _ => None,
            })
            .collect();
        Some(Self(mapped))
    }

    #[inline(always)]
    fn decode(&self, input: &mut &[u8]) -> DecodeResult<ArchivedSide> {
        let idx = read_long(input)?;
        let Some(entry) = usize::try_from(idx).ok().and_then(|i| self.0.get(i)) else {
            return Err(enum_index_out_of_range(idx));
        };
        entry.ok_or_else(|| DecodeError::new(format!("unsupported Perpl side enum index {idx}")))
    }
}

enum OrderRequestOp {
    ExpiryBlock(NullableKind),
    Skip(SkipOp),
}

struct OrderRequestPlan(Vec<OrderRequestOp>);

impl OrderRequestPlan {
    fn compile(plan: &[Node], node: usize) -> Option<Self> {
        let Node::Record(fields) = &plan[node] else {
            return None;
        };
        let mut ops = Vec::with_capacity(fields.len());
        for (name, field_node) in fields {
            match name.as_str() {
                "expiryBlock" => {
                    let kind = compile_nullable(plan, *field_node, |n| matches!(n, Node::Long))?;
                    ops.push(OrderRequestOp::ExpiryBlock(kind));
                }
                _ => ops.push(OrderRequestOp::Skip(compile_skip(plan, *field_node))),
            }
        }
        Some(Self(ops))
    }

    #[inline]
    fn decode(&self, plan: &[Node], input: &mut &[u8]) -> DecodeResult<ArchivedOrderRequest> {
        let mut expiry_block = None;
        for op in &self.0 {
            match *op {
                OrderRequestOp::ExpiryBlock(kind) => {
                    expiry_block = read_nullable(kind, input, read_u64)?;
                }
                OrderRequestOp::Skip(skip) => skip_op(skip, plan, input)?,
            }
        }
        Ok(ArchivedOrderRequest { expiry_block })
    }
}

enum OrderOp {
    AccountId,
    OrderId,
    Side(SideMap),
    PriceRaw(BytesKind),
    LotRaw(BytesKind),
    ExpiryBlock(NullableKind),
    Skip(SkipOp),
}

struct OrderPlan(Vec<OrderOp>);

impl OrderPlan {
    fn compile(plan: &[Node], node: usize) -> Option<Self> {
        let Node::Record(fields) = &plan[node] else {
            return None;
        };
        let mut has_account = false;
        let mut has_order = false;
        let mut has_side = false;
        let mut has_price = false;
        let mut has_lot = false;
        let mut ops = Vec::with_capacity(fields.len());
        for (name, field_node) in fields {
            match name.as_str() {
                "accountId" => {
                    if !matches!(plan[*field_node], Node::Long) {
                        return None;
                    }
                    has_account = true;
                    ops.push(OrderOp::AccountId);
                }
                "orderId" => {
                    if !matches!(plan[*field_node], Node::Long) {
                        return None;
                    }
                    has_order = true;
                    ops.push(OrderOp::OrderId);
                }
                "side" => {
                    let map = SideMap::compile(plan, *field_node)?;
                    has_side = true;
                    ops.push(OrderOp::Side(map));
                }
                "priceRaw" => {
                    let kind = compile_bytes_kind(&plan[*field_node])?;
                    has_price = true;
                    ops.push(OrderOp::PriceRaw(kind));
                }
                "lotRaw" => {
                    let kind = compile_bytes_kind(&plan[*field_node])?;
                    has_lot = true;
                    ops.push(OrderOp::LotRaw(kind));
                }
                "expiryBlock" => {
                    let kind = compile_nullable(plan, *field_node, |n| matches!(n, Node::Long))?;
                    ops.push(OrderOp::ExpiryBlock(kind));
                }
                _ => ops.push(OrderOp::Skip(compile_skip(plan, *field_node))),
            }
        }
        (has_account && has_order && has_side && has_price && has_lot).then_some(Self(ops))
    }

    #[inline]
    fn decode(&self, plan: &[Node], input: &mut &[u8]) -> DecodeResult<ArchivedOrder> {
        let mut account_id = 0u64;
        let mut order_id = 0u64;
        let mut side = ArchivedSide::Buy;
        let mut price_raw = None;
        let mut lot_raw = None;
        let mut expiry_block: Option<Option<u64>> = None;
        for op in &self.0 {
            match op {
                OrderOp::AccountId => account_id = read_u64(input)?,
                OrderOp::OrderId => order_id = read_u64(input)?,
                OrderOp::Side(map) => side = map.decode(input)?,
                OrderOp::PriceRaw(kind) => {
                    price_raw = Some(UnscaledDecimal::from_slice(read_raw_bytes(*kind, input)?));
                }
                OrderOp::LotRaw(kind) => {
                    lot_raw = Some(UnscaledDecimal::from_slice(read_raw_bytes(*kind, input)?));
                }
                OrderOp::ExpiryBlock(kind) => {
                    expiry_block = Some(read_nullable(*kind, input, read_u64)?);
                }
                OrderOp::Skip(skip) => skip_op(*skip, plan, input)?,
            }
        }
        Ok(ArchivedOrder {
            account_id,
            order_id,
            side,
            price_raw: price_raw.expect("compiled OrderPlan has priceRaw"),
            lot_raw: lot_raw.expect("compiled OrderPlan has lotRaw"),
            expiry_block,
        })
    }
}

enum OrderIdOp {
    AccountId,
    OrderId,
    Skip(SkipOp),
}

struct OrderIdPlan(Vec<OrderIdOp>);

impl OrderIdPlan {
    fn compile(plan: &[Node], node: usize) -> Option<Self> {
        let Node::Record(fields) = &plan[node] else {
            return None;
        };
        let mut has_account = false;
        let mut has_order = false;
        let mut ops = Vec::with_capacity(fields.len());
        for (name, field_node) in fields {
            match name.as_str() {
                "accountId" => {
                    if !matches!(plan[*field_node], Node::Long) {
                        return None;
                    }
                    has_account = true;
                    ops.push(OrderIdOp::AccountId);
                }
                "orderId" => {
                    if !matches!(plan[*field_node], Node::Long) {
                        return None;
                    }
                    has_order = true;
                    ops.push(OrderIdOp::OrderId);
                }
                _ => ops.push(OrderIdOp::Skip(compile_skip(plan, *field_node))),
            }
        }
        (has_account && has_order).then_some(Self(ops))
    }

    #[inline]
    fn decode(&self, plan: &[Node], input: &mut &[u8]) -> DecodeResult<ArchivedOrderId> {
        let mut account_id = 0u64;
        let mut order_id = 0u64;
        for op in &self.0 {
            match *op {
                OrderIdOp::AccountId => account_id = read_u64(input)?,
                OrderIdOp::OrderId => order_id = read_u64(input)?,
                OrderIdOp::Skip(skip) => skip_op(skip, plan, input)?,
            }
        }
        Ok(ArchivedOrderId {
            account_id,
            order_id,
        })
    }
}

enum MakerFillOp {
    AccountId,
    OrderId,
    PriceRaw(BytesKind),
    FilledLotRaw(BytesKind),
    RemainingLotRaw(NullableKind, BytesKind),
    Skip(SkipOp),
}

struct MakerFillPlan(Vec<MakerFillOp>);

impl MakerFillPlan {
    fn compile(plan: &[Node], node: usize) -> Option<Self> {
        let Node::Record(fields) = &plan[node] else {
            return None;
        };
        let mut has_account = false;
        let mut has_order = false;
        let mut has_price = false;
        let mut has_filled = false;
        let mut ops = Vec::with_capacity(fields.len());
        for (name, field_node) in fields {
            match name.as_str() {
                "accountId" => {
                    if !matches!(plan[*field_node], Node::Long) {
                        return None;
                    }
                    has_account = true;
                    ops.push(MakerFillOp::AccountId);
                }
                "orderId" => {
                    if !matches!(plan[*field_node], Node::Long) {
                        return None;
                    }
                    has_order = true;
                    ops.push(MakerFillOp::OrderId);
                }
                "priceRaw" => {
                    let kind = compile_bytes_kind(&plan[*field_node])?;
                    has_price = true;
                    ops.push(MakerFillOp::PriceRaw(kind));
                }
                "filledLotRaw" => {
                    let kind = compile_bytes_kind(&plan[*field_node])?;
                    has_filled = true;
                    ops.push(MakerFillOp::FilledLotRaw(kind));
                }
                "remainingLotRaw" => {
                    let (null_kind, bytes_kind) = match &plan[*field_node] {
                        Node::Bytes => (NullableKind::Direct, BytesKind::Bytes),
                        Node::Fixed(n) => (NullableKind::Direct, BytesKind::Fixed(*n)),
                        Node::Union(branches) if branches.len() == 2 => {
                            if matches!(plan[branches[0]], Node::Null) {
                                (
                                    NullableKind::Union { null_idx: 0 },
                                    compile_bytes_kind(&plan[branches[1]])?,
                                )
                            } else if matches!(plan[branches[1]], Node::Null) {
                                (
                                    NullableKind::Union { null_idx: 1 },
                                    compile_bytes_kind(&plan[branches[0]])?,
                                )
                            } else {
                                return None;
                            }
                        }
                        _ => return None,
                    };
                    ops.push(MakerFillOp::RemainingLotRaw(null_kind, bytes_kind));
                }
                _ => ops.push(MakerFillOp::Skip(compile_skip(plan, *field_node))),
            }
        }
        (has_account && has_order && has_price && has_filled).then_some(Self(ops))
    }

    #[inline]
    fn decode(&self, plan: &[Node], input: &mut &[u8]) -> DecodeResult<ArchivedMakerFill> {
        let mut account_id = 0u64;
        let mut order_id = 0u64;
        let mut price_raw = None;
        let mut filled_lot_raw = None;
        let mut remaining_lot_raw = None;
        for op in &self.0 {
            match *op {
                MakerFillOp::AccountId => account_id = read_u64(input)?,
                MakerFillOp::OrderId => order_id = read_u64(input)?,
                MakerFillOp::PriceRaw(kind) => {
                    price_raw = Some(UnscaledDecimal::from_slice(read_raw_bytes(kind, input)?));
                }
                MakerFillOp::FilledLotRaw(kind) => {
                    filled_lot_raw =
                        Some(UnscaledDecimal::from_slice(read_raw_bytes(kind, input)?));
                }
                MakerFillOp::RemainingLotRaw(null_kind, bytes_kind) => {
                    remaining_lot_raw = read_nullable(null_kind, input, |inp| {
                        Ok(UnscaledDecimal::from_slice(read_raw_bytes(
                            bytes_kind, inp,
                        )?))
                    })?;
                }
                MakerFillOp::Skip(skip) => skip_op(skip, plan, input)?,
            }
        }
        Ok(ArchivedMakerFill {
            account_id,
            order_id,
            price_raw: price_raw.expect("compiled MakerFillPlan has priceRaw"),
            filled_lot_raw: filled_lot_raw.expect("compiled MakerFillPlan has filledLotRaw"),
            remaining_lot_raw,
        })
    }
}

enum ClearingOp {
    Reason,
    AccountId,
    OrderId,
    Skip(SkipOp),
}

struct ClearingPlan(Vec<ClearingOp>);

impl ClearingPlan {
    fn compile(plan: &[Node], node: usize) -> Option<Self> {
        let Node::Record(fields) = &plan[node] else {
            return None;
        };
        let mut has_reason = false;
        let mut has_account = false;
        let mut has_order = false;
        let mut ops = Vec::with_capacity(fields.len());
        for (name, field_node) in fields {
            match name.as_str() {
                "reason" => {
                    if !matches!(plan[*field_node], Node::String) {
                        return None;
                    }
                    has_reason = true;
                    ops.push(ClearingOp::Reason);
                }
                "accountId" => {
                    if !matches!(plan[*field_node], Node::Long) {
                        return None;
                    }
                    has_account = true;
                    ops.push(ClearingOp::AccountId);
                }
                "orderId" => {
                    if !matches!(plan[*field_node], Node::Long) {
                        return None;
                    }
                    has_order = true;
                    ops.push(ClearingOp::OrderId);
                }
                _ => ops.push(ClearingOp::Skip(compile_skip(plan, *field_node))),
            }
        }
        (has_reason && has_account && has_order).then_some(Self(ops))
    }

    #[inline]
    fn decode(&self, plan: &[Node], input: &mut &[u8]) -> DecodeResult<ArchivedClearing> {
        let mut reason = String::new();
        let mut account_id = 0u64;
        let mut order_id = 0u64;
        for op in &self.0 {
            match *op {
                ClearingOp::Reason => reason = read_str(input)?.to_owned(),
                ClearingOp::AccountId => account_id = read_u64(input)?,
                ClearingOp::OrderId => order_id = read_u64(input)?,
                ClearingOp::Skip(skip) => skip_op(skip, plan, input)?,
            }
        }
        Ok(ArchivedClearing {
            reason,
            account_id,
            order_id,
        })
    }
}

struct PayloadPlan {
    order_request: OrderRequestPlan,
    order_placed: OrderPlan,
    order_changed: OrderPlan,
    order_cancelled: OrderIdPlan,
    order_cancelled_by_authority: OrderIdPlan,
    maker_order_filled: MakerFillPlan,
    taker_order_filled: SkipOp,
    clearing_order: ClearingPlan,
    order_post_failed: SkipOp,
    unable_to_cancel_order: SkipOp,
    maker_order_settlement_failed: OrderIdPlan,
    order_batch_completed: SkipOp,
    position_closed: SkipOp,
    order_expired: Option<OrderIdPlan>,
}

impl PayloadPlan {
    fn compile(plan: &[Node], node: usize) -> Option<Self> {
        let Node::Union(branches) = &plan[node] else {
            return None;
        };
        if branches.len() != 13 && branches.len() != 14 {
            return None;
        }
        Some(Self {
            order_request: OrderRequestPlan::compile(plan, branches[0])?,
            order_placed: OrderPlan::compile(plan, branches[1])?,
            order_changed: OrderPlan::compile(plan, branches[2])?,
            order_cancelled: OrderIdPlan::compile(plan, branches[3])?,
            order_cancelled_by_authority: OrderIdPlan::compile(plan, branches[4])?,
            maker_order_filled: MakerFillPlan::compile(plan, branches[5])?,
            taker_order_filled: compile_skip(plan, branches[6]),
            clearing_order: ClearingPlan::compile(plan, branches[7])?,
            order_post_failed: compile_skip(plan, branches[8]),
            unable_to_cancel_order: compile_skip(plan, branches[9]),
            maker_order_settlement_failed: OrderIdPlan::compile(plan, branches[10])?,
            order_batch_completed: compile_skip(plan, branches[11]),
            position_closed: compile_skip(plan, branches[12]),
            order_expired: match branches.get(13) {
                Some(b) => Some(OrderIdPlan::compile(plan, *b)?),
                None => None,
            },
        })
    }

    #[inline]
    fn decode(&self, plan: &[Node], input: &mut &[u8]) -> DecodeResult<ArchivedPayload> {
        let idx = read_long(input)?;
        match idx {
            0 => Ok(ArchivedPayload::OrderRequest(
                self.order_request.decode(plan, input)?,
            )),
            1 => Ok(ArchivedPayload::OrderPlaced(
                self.order_placed.decode(plan, input)?,
            )),
            2 => Ok(ArchivedPayload::OrderChanged(
                self.order_changed.decode(plan, input)?,
            )),
            3 => Ok(ArchivedPayload::OrderCancelled(
                self.order_cancelled.decode(plan, input)?,
            )),
            4 => Ok(ArchivedPayload::OrderCancelledByAuthority(
                self.order_cancelled_by_authority.decode(plan, input)?,
            )),
            5 => Ok(ArchivedPayload::MakerOrderFilled(
                self.maker_order_filled.decode(plan, input)?,
            )),
            6 => {
                skip_op(self.taker_order_filled, plan, input)?;
                Ok(ArchivedPayload::TakerOrderFilled(IgnoredAny))
            }
            7 => Ok(ArchivedPayload::ClearingOrder(
                self.clearing_order.decode(plan, input)?,
            )),
            8 => {
                skip_op(self.order_post_failed, plan, input)?;
                Ok(ArchivedPayload::OrderPostFailed(IgnoredAny))
            }
            9 => {
                skip_op(self.unable_to_cancel_order, plan, input)?;
                Ok(ArchivedPayload::UnableToCancelOrder(IgnoredAny))
            }
            10 => Ok(ArchivedPayload::MakerOrderSettlementFailed(
                self.maker_order_settlement_failed.decode(plan, input)?,
            )),
            11 => {
                skip_op(self.order_batch_completed, plan, input)?;
                Ok(ArchivedPayload::OrderBatchCompleted(IgnoredAny))
            }
            12 => {
                skip_op(self.position_closed, plan, input)?;
                Ok(ArchivedPayload::PositionClosed(IgnoredAny))
            }
            13 => {
                let Some(order_expired) = &self.order_expired else {
                    return Err(union_index_out_of_range(idx));
                };
                Ok(ArchivedPayload::OrderExpired(
                    order_expired.decode(plan, input)?,
                ))
            }
            _ => Err(union_index_out_of_range(idx)),
        }
    }
}

enum EventFieldOp {
    BlockNumber,
    TransactionIndex(NullableKind),
    LogIndex,
    TimestampNs,
    TransactionHash(BytesKind),
    Payload(PayloadPlan),
    ReceivedTimestampNs(NullableKind),
    Skip(SkipOp),
}

pub(super) struct PerplEventPlan {
    fields: Vec<EventFieldOp>,
}

pub(super) fn compile_perpl_event(schema: &CompiledSchema) -> Option<PerplEventPlan> {
    let plan = &schema.plan;
    let Node::Record(fields) = &plan[schema.root] else {
        return None;
    };
    let mut has_block = false;
    let mut has_log = false;
    let mut has_ts = false;
    let mut has_tx_hash = false;
    let mut has_payload = false;
    let mut ops = Vec::with_capacity(fields.len());
    for (name, field_node) in fields {
        match name.as_str() {
            "blockNumber" => {
                if !matches!(plan[*field_node], Node::Long) {
                    return None;
                }
                has_block = true;
                ops.push(EventFieldOp::BlockNumber);
            }
            "transactionIndex" => {
                let kind = compile_nullable(plan, *field_node, |n| matches!(n, Node::Long))?;
                ops.push(EventFieldOp::TransactionIndex(kind));
            }
            "logIndex" => {
                if !matches!(plan[*field_node], Node::Long) {
                    return None;
                }
                has_log = true;
                ops.push(EventFieldOp::LogIndex);
            }
            "timestampNs" => {
                if !matches!(plan[*field_node], Node::Long) {
                    return None;
                }
                has_ts = true;
                ops.push(EventFieldOp::TimestampNs);
            }
            "transactionHash" => {
                let kind = compile_bytes_kind(&plan[*field_node])?;
                has_tx_hash = true;
                ops.push(EventFieldOp::TransactionHash(kind));
            }
            "payload" => {
                let payload_plan = PayloadPlan::compile(plan, *field_node)?;
                has_payload = true;
                ops.push(EventFieldOp::Payload(payload_plan));
            }
            "receivedTimestampNs" => {
                let kind = compile_nullable(plan, *field_node, |n| matches!(n, Node::Long))?;
                ops.push(EventFieldOp::ReceivedTimestampNs(kind));
            }
            _ => ops.push(EventFieldOp::Skip(compile_skip(plan, *field_node))),
        }
    }
    (has_block && has_log && has_ts && has_tx_hash && has_payload)
        .then_some(PerplEventPlan { fields: ops })
}

pub(super) fn decode_perpl_event(
    event_plan: &PerplEventPlan,
    schema: &CompiledSchema,
    input: &mut &[u8],
) -> DecodeResult<ArchivedOrderEvent> {
    let plan = &schema.plan;
    let mut block_number = 0u64;
    let mut transaction_index = None;
    let mut log_index = 0u64;
    let mut timestamp_ns = 0i64;
    let mut transaction_hash = None;
    let mut payload = None;
    let mut received_timestamp_ns = None;

    for op in &event_plan.fields {
        match op {
            EventFieldOp::BlockNumber => block_number = read_u64(input)?,
            EventFieldOp::TransactionIndex(kind) => {
                transaction_index = read_nullable(*kind, input, read_u64)?;
            }
            EventFieldOp::LogIndex => log_index = read_u64(input)?,
            EventFieldOp::TimestampNs => timestamp_ns = read_long(input)?,
            EventFieldOp::TransactionHash(kind) => {
                transaction_hash = Some(Hex::from_slice(read_raw_bytes(*kind, input)?));
            }
            EventFieldOp::Payload(payload_plan) => {
                payload = Some(payload_plan.decode(plan, input)?);
            }
            EventFieldOp::ReceivedTimestampNs(kind) => {
                received_timestamp_ns = read_nullable(*kind, input, read_long)?;
            }
            EventFieldOp::Skip(skip) => skip_op(*skip, plan, input)?,
        }
    }

    Ok(ArchivedOrderEvent {
        block_number,
        transaction_index,
        log_index,
        timestamp_ns,
        transaction_hash: transaction_hash.expect("compiled PerplEventPlan has transactionHash"),
        payload: payload.expect("compiled PerplEventPlan has payload"),
        received_timestamp_ns,
    })
}

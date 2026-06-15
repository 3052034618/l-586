export type EventType =
  'abnormal_parking' |
  'pedestrian_intrusion' |
  'traffic_accident' |
  'vehicle_breakdown' |
  'road_damage' |
  'congestion' |
  'weather_hazard';

export type SeverityLevel = 'low' | 'medium' | 'high' | 'critical';

export type WorkOrderStatus =
  'pending' |
  'assigned' |
  'dispatched' |
  'arrived' |
  'processing' |
  'completed' |
  'cancelled';

export type RescueResourceType =
  'tow_truck' |
  'ambulance' |
  'fire_truck' |
  'patrol_car';

export type ControlType =
  'speed_limit' |
  'lane_closure' |
  'ramp_closure' |
  'diversion';

export type BillStatus = 'unpaid' | 'paid' | 'disputed' | 'settled';

export interface Location {
  highwayId: string;
  highwayName: string;
  direction: string;
  mileage: number;
  latitude: number;
  longitude: number;
  lane?: string;
}

export interface EventDetectData {
  id?: string;
  eventType: EventType;
  severity: SeverityLevel;
  location: Location;
  description: string;
  detectedAt: Date;
  trafficCondition: TrafficCondition;
  images?: string[];
  reportedBy?: string;
  source?: string;
}

export interface TrafficCondition {
  flow: number;
  speed: number;
  occupancy: number;
  congestionLevel: number;
  adjacentSegments: SegmentTraffic[];
}

export interface SegmentTraffic {
  segmentId: string;
  flow: number;
  speed: number;
  occupancy: number;
}

export interface RescueUnit {
  id: string;
  name: string;
  type: RescueResourceType;
  location: {
    latitude: number;
    longitude: number;
    baseMileage: number;
    highwayId: string;
  };
  availableVehicles: number;
  totalVehicles: number;
  contactPerson: string;
  contactPhone: string;
  averageResponseTime: number;
}

export interface WorkOrder {
  id: string;
  eventId: string;
  eventType: EventType;
  severity: SeverityLevel;
  location: Location;
  description: string;
  status: WorkOrderStatus;
  assignedUnits: AssignedUnit[];
  controlPlanId?: string;
  priority: number;
  estimatedArrivalTime?: Date;
  createdAt: Date;
  assignedAt?: Date;
  dispatchedAt?: Date;
  arrivedAt?: Date;
  completedAt?: Date;
  cancellationReason?: string;
}

export interface AssignedUnit {
  unitId: string;
  unitName: string;
  resourceType: RescueResourceType;
  distanceKm: number;
  eta: number;
  vehicleId?: string;
  driverName?: string;
  driverPhone?: string;
}

export interface ControlPlan {
  id: string;
  eventId: string;
  workOrderId: string;
  measures: ControlMeasure[];
  effectiveFrom: Date;
  effectiveTo?: Date;
  status: 'active' | 'expired' | 'cancelled';
  generatedAt: Date;
  publishedTo: string[];
  vmsMessages: VMSMessage[];
}

export interface ControlMeasure {
  type: ControlType;
  details: SpeedLimitDetail | LaneClosureDetail | RampClosureDetail | DiversionDetail;
  affectedRange: {
    startMileage: number;
    endMileage: number;
    direction: string;
  };
}

export interface SpeedLimitDetail {
  limitKmh: number;
  reason: string;
}

export interface LaneClosureDetail {
  closedLanes: string[];
  openLanes: string[];
  reason: string;
}

export interface RampClosureDetail {
  rampId: string;
  rampName: string;
  direction: string;
}

export interface DiversionDetail {
  diversionRoute: string;
  alternativeRoads: string[];
}

export interface VMSMessage {
  boardId: string;
  location: string;
  message: string;
  priority: number;
  sentAt?: Date;
  confirmedAt?: Date;
}

export interface DisposalResult {
  workOrderId: string;
  eventId: string;
  unitId: string;
  arrivedAt: Date;
  completedAt: Date;
  disposalMeasures: string[];
  personnelCount: number;
  vehicleCount: number;
  injuries?: number;
  fatalities?: number;
  towedVehicles?: string[];
  roadCondition: string;
  trafficRestored: boolean;
  trafficRestoredAt?: Date;
  photos: string[];
  remarks: string;
  operatorName: string;
}

export interface ReviewRecord {
  id: string;
  eventId: string;
  eventType: EventType;
  location: Location;
  historicalComparison: HistoricalComparison[];
  rootCauseAnalysis: string;
  improvementSuggestions: string[];
  lessonsLearned: string[];
  createdAt: Date;
}

export interface HistoricalComparison {
  similarEventId: string;
  similarity: number;
  eventAt: Date;
  disposalDuration: number;
  trafficRestorationTime: number;
  comparisonNotes: string;
}

export interface RiskHazard {
  id: string;
  highwayId: string;
  highwayName: string;
  location: Location;
  eventType: EventType;
  occurrenceCount: number;
  firstOccurrence: Date;
  lastOccurrence: Date;
  riskLevel: 'high' | 'medium' | 'low';
  notifiedDepartments: string[];
  notifiedAt: Date;
  status: 'open' | 'in_progress' | 'resolved';
  maintenanceNote?: string;
  resolvedAt?: Date;
}

export interface Bill {
  id: string;
  workOrderId: string;
  eventId: string;
  unitId: string;
  unitName: string;
  items: BillItem[];
  totalAmount: number;
  travelDistanceKm: number;
  rescueDurationHours: number;
  status: BillStatus;
  createdAt: Date;
  paidAt?: Date;
  settlementPeriod?: string;
}

export interface BillItem {
  code: string;
  name: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  amount: number;
  remark?: string;
}

export interface SettlementRecord {
  id: string;
  period: string;
  highwayId: string;
  billCount: number;
  totalAmount: number;
  paidAmount: number;
  unpaidAmount: number;
  status: 'pending' | 'in_progress' | 'completed';
  createdAt: Date;
  items: SettlementItem[];
}

export interface SettlementItem {
  billId: string;
  unitId: string;
  unitName: string;
  amount: number;
  status: BillStatus;
}

export interface DailyReport {
  id: string;
  reportDate: string;
  area?: string;
  highwayStats: HighwayReportStat[];
  overallStats: OverallStats;
  generatedAt: Date;
}

export interface HighwayReportStat {
  highwayId: string;
  highwayName: string;
  eventCount: number;
  eventBreakdown: Record<string, number>;
  avgResponseTime: number;
  avgDisposalTime: number;
  avgTrafficRestorationTime: number;
  workOrderCount: number;
  completedWorkOrders: number;
  riskHazardsIdentified: number;
}

export interface OverallStats {
  totalEvents: number;
  totalWorkOrders: number;
  completionRate: number;
  avgResponseTime: number;
  avgDisposalTime: number;
  avgTrafficRestorationTime: number;
  totalBillsAmount: number;
  highRiskHazards: number;
}

export interface WSMessage {
  type: 'work_order' | 'control_plan' | 'bill' | 'event' | 'report' | 'hazard' | 'system';
  action: 'created' | 'updated' | 'cancelled' | 'completed' | 'assigned' | 'alert' | 'settlement_created';
  data: any;
  timestamp: Date;
  recipients: string[];
}

export type NotificationRole = 'road_admin' | 'traffic_police' | 'rescue_unit' | 'operation_management';

import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';

const DEFAULT_OTLP_ENDPOINT = 'http://localhost:4318';
const DEFAULT_SERVICE_NAME = 'software-factory';

export interface TelemetryOptions {
  serviceName?: string;
  otlpEndpoint?: string;
  metricExportIntervalMillis?: number;
}

export function startTelemetry(options: TelemetryOptions = {}): NodeSDK {
  const endpoint = (options.otlpEndpoint ?? process.env['OTEL_EXPORTER_OTLP_ENDPOINT'] ?? DEFAULT_OTLP_ENDPOINT).replace(/\/+$/, '');
  const serviceName = options.serviceName ?? process.env['OTEL_SERVICE_NAME'] ?? DEFAULT_SERVICE_NAME;

  const traceExporter = new OTLPTraceExporter({ url: `${endpoint}/v1/traces` });
  const metricExporter = new OTLPMetricExporter({ url: `${endpoint}/v1/metrics` });
  const metricReader = new PeriodicExportingMetricReader({
    exporter: metricExporter,
    exportIntervalMillis: options.metricExportIntervalMillis ?? 10_000,
  });

  const sdk = new NodeSDK({ serviceName, traceExporter, metricReaders: [metricReader] });
  sdk.start();

  return sdk;
}

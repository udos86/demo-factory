/**
 * Configures OpenTelemetry OTLP HTTP trace/metric export and Temporal trace propagation.
 */
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { defaultResource, resourceFromAttributes } from '@opentelemetry/resources';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace';
import { OpenTelemetryPlugin, type OpenTelemetryPluginOptions } from '@temporalio/interceptors-opentelemetry';

const OTEL_ENV_VARS = {
  OTLP_ENDPOINT: 'OTEL_EXPORTER_OTLP_ENDPOINT',
  SERVICE_NAME: 'OTEL_SERVICE_NAME',
} as const;

const DEFAULT_OTLP_ENDPOINT = 'http://localhost:4318';
const DEFAULT_SERVICE_NAME = 'demo-factory';

export interface TelemetryOptions {
  serviceName?: string;
  otlpEndpoint?: string;
  metricExportIntervalMillis?: number;
}

export interface TelemetryRuntime {
  sdk: NodeSDK;
  temporalPlugin: OpenTelemetryPlugin;
  shutdown: () => Promise<void>;
}

/** Starts the OTEL NodeSDK and returns a Temporal plugin plus a graceful shutdown handle. */
export function startTelemetry(options: TelemetryOptions = {}): TelemetryRuntime {
  const endpoint = (options.otlpEndpoint ?? process.env[OTEL_ENV_VARS.OTLP_ENDPOINT] ?? DEFAULT_OTLP_ENDPOINT).replace(/\/+$/, '');
  const serviceName = options.serviceName ?? process.env[OTEL_ENV_VARS.SERVICE_NAME] ?? DEFAULT_SERVICE_NAME;

  const resource = defaultResource().merge(resourceFromAttributes({ 'service.name': serviceName }));
  const traceExporter = new OTLPTraceExporter({ url: `${endpoint}/v1/traces` });
  const spanProcessor = new BatchSpanProcessor({ exporter: traceExporter });
  const metricExporter = new OTLPMetricExporter({ url: `${endpoint}/v1/metrics` });
  const metricReader = new PeriodicExportingMetricReader({
    exporter: metricExporter,
    exportIntervalMillis: options.metricExportIntervalMillis ?? 10_000,
  });

  const sdk = new NodeSDK({ resource, spanProcessors: [spanProcessor], metricReaders: [metricReader] });
  sdk.start();

  const temporalPlugin = new OpenTelemetryPlugin({
    resource: resource as unknown as OpenTelemetryPluginOptions['resource'],
    spanProcessor: spanProcessor as unknown as OpenTelemetryPluginOptions['spanProcessor'],
  });

  return {
    sdk,
    temporalPlugin,
    shutdown: () => sdk.shutdown(),
  };
}

package com.imagent.agent.config;

import com.imagent.common.constant.InternalAuthConstants;
import com.imagent.common.constant.MqConstants;
import io.netty.channel.ChannelOption;
import org.springframework.amqp.core.AcknowledgeMode;
import org.springframework.amqp.core.AnonymousQueue;
import org.springframework.amqp.core.Binding;
import org.springframework.amqp.core.BindingBuilder;
import org.springframework.amqp.core.DirectExchange;
import org.springframework.amqp.core.FanoutExchange;
import org.springframework.amqp.core.Queue;
import org.springframework.amqp.core.QueueBuilder;
import org.springframework.amqp.rabbit.config.SimpleRabbitListenerContainerFactory;
import org.springframework.amqp.rabbit.connection.ConnectionFactory;
import org.springframework.amqp.support.converter.Jackson2JsonMessageConverter;
import org.springframework.amqp.support.converter.MessageConverter;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.client.reactive.ReactorClientHttpConnector;
import org.springframework.web.reactive.function.client.WebClient;
import reactor.netty.http.client.HttpClient;

import java.time.Duration;

/**
 * Agent Worker 基础设施配置：MQ 拓扑（任务队列 + 死信队列 + 控制信号广播队列）与 WebClient
 */
@Configuration
public class AgentInfraConfig {

    @Bean
    public MessageConverter jacksonMessageConverter() {
        return new Jackson2JsonMessageConverter();
    }

    @Bean
    public DirectExchange pushExchange() {
        return new DirectExchange(MqConstants.PUSH_EXCHANGE, true, false);
    }

    @Bean
    public DirectExchange agentExchange() {
        return new DirectExchange(MqConstants.AGENT_EXCHANGE, true, false);
    }

    @Bean
    public DirectExchange agentDeadLetterExchange() {
        return new DirectExchange(MqConstants.AGENT_DLX_EXCHANGE, true, false);
    }

    @Bean
    public Queue agentTaskQueue() {
        return QueueBuilder.durable(MqConstants.AGENT_TASK_QUEUE)
                .deadLetterExchange(MqConstants.AGENT_DLX_EXCHANGE)
                .deadLetterRoutingKey(MqConstants.AGENT_TASK_DLQ_ROUTING_KEY)
                .build();
    }

    @Bean
    public Queue agentTaskDlq() {
        return QueueBuilder.durable(MqConstants.AGENT_TASK_DLQ).build();
    }

    @Bean
    public Binding agentTaskBinding() {
        return BindingBuilder.bind(agentTaskQueue())
                .to(agentExchange())
                .with(MqConstants.AGENT_TASK_ROUTING_KEY);
    }

    @Bean
    public Binding agentTaskDlqBinding() {
        return BindingBuilder.bind(agentTaskDlq())
                .to(agentDeadLetterExchange())
                .with(MqConstants.AGENT_TASK_DLQ_ROUTING_KEY);
    }

    @Bean
    public Queue agentResumeQueue() {
        return QueueBuilder.durable(MqConstants.AGENT_RESUME_QUEUE)
                .deadLetterExchange(MqConstants.AGENT_DLX_EXCHANGE)
                .deadLetterRoutingKey(MqConstants.AGENT_TASK_DLQ_ROUTING_KEY)
                .build();
    }

    @Bean
    public Binding agentResumeBinding() {
        return BindingBuilder.bind(agentResumeQueue())
                .to(agentExchange())
                .with(MqConstants.AGENT_RESUME_ROUTING_KEY);
    }

    @Bean
    public FanoutExchange agentControlExchange() {
        return new FanoutExchange(MqConstants.AGENT_CTRL_EXCHANGE, true, false);
    }

    /**
     * 每个 Worker 实例独占一个匿名控制队列，绑定 Fanout 交换机，
     * 保证多 Worker 扩容时“实时打断”和“审批唤醒”能瞬间广播到每个实例。
     */
    @Bean
    public Queue agentCtrlQueue() {
        return new AnonymousQueue();
    }

    @Bean
    public Binding agentCtrlBinding(Queue agentCtrlQueue, FanoutExchange agentControlExchange) {
        return BindingBuilder.bind(agentCtrlQueue).to(agentControlExchange);
    }

    @Bean("agentManualAckContainerFactory")
    public SimpleRabbitListenerContainerFactory agentManualAckContainerFactory(
            ConnectionFactory connectionFactory,
            MessageConverter jacksonMessageConverter) {
        SimpleRabbitListenerContainerFactory factory = new SimpleRabbitListenerContainerFactory();
        factory.setConnectionFactory(connectionFactory);
        factory.setMessageConverter(jacksonMessageConverter);
        factory.setAcknowledgeMode(AcknowledgeMode.MANUAL);
        factory.setPrefetchCount(4);
        factory.setDefaultRequeueRejected(false);
        return factory;
    }

    @Bean
    public WebClient llmWebClient(AgentProperties properties) {
        long idleSec = Math.max(15L, properties.getStepTimeoutSeconds());
        HttpClient httpClient = HttpClient.create()
                .followRedirect(false)
                .option(ChannelOption.CONNECT_TIMEOUT_MILLIS, 5000)
                .responseTimeout(Duration.ofSeconds(idleSec));
        return WebClient.builder()
                .clientConnector(new ReactorClientHttpConnector(httpClient))
                .build();
    }

    @Bean
    public WebClient imServerWebClient(AgentProperties properties) {
        HttpClient httpClient = HttpClient.create()
                .option(ChannelOption.CONNECT_TIMEOUT_MILLIS, 3000)
                .responseTimeout(Duration.ofSeconds(12));
        return WebClient.builder()
                .clientConnector(new ReactorClientHttpConnector(httpClient))
                .baseUrl(properties.getServerBaseUrl())
                .defaultHeader(InternalAuthConstants.HEADER_INTERNAL_TOKEN, properties.getInternalToken())
                .build();
    }
}

package com.imagent.agent.tool;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.imagent.agent.engine.AgentTool;
import com.imagent.agent.engine.AgentToolContext;
import com.imagent.agent.entity.GroupReminderEntity;
import com.imagent.agent.mapper.GroupReminderMapper;
import com.imagent.common.constant.RedisKeys;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 群聊提醒创建工具（写操作工具，requiresApproval = true）
 * 统一使用 Asia/Shanghai 时区（与 MySQL serverTimezone 保持一致），并在审批前规范化 remindTime，
 * 确保审批卡片展示时间与审批通过后实际落库/触发时间完全一致。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class CreateGroupReminderTool implements AgentTool {

    public static final ZoneId BIZ_ZONE = ZoneId.of("Asia/Shanghai");
    private static final DateTimeFormatter FMT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");
    private static final DateTimeFormatter FMT_MINUTE = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm");
    private static final Pattern RELATIVE_SEC = Pattern.compile("(\\d+)\\s*秒后");
    private static final Pattern RELATIVE_MIN = Pattern.compile("(\\d+)\\s*分钟后");
    private static final Pattern RELATIVE_HOUR = Pattern.compile("(\\d+)\\s*小时后");

    private final GroupReminderMapper groupReminderMapper;
    private final StringRedisTemplate redisTemplate;
    private final ObjectMapper objectMapper;

    @Override
    public String name() {
        return "create_group_reminder";
    }

    @Override
    public String description() {
        return "在当前会话中创建一条日程/会议提醒记录（属于写操作，执行前需经会话成员审批确认，到点自动推群通知）。";
    }

    @Override
    public String parametersSchemaJson() {
        return """
                {
                  "type": "object",
                  "properties": {
                    "title": { "type": "string", "description": "提醒标题，如：项目周会提醒" },
                    "content": { "type": "string", "description": "提醒详情内容" },
                    "remindTime": { "type": "string", "description": "计划提醒时间，支持 yyyy-MM-dd HH:mm:ss、yyyy-MM-dd HH:mm 或相对时间如 15秒后 / 10分钟后 / 2小时后" }
                  },
                  "required": ["title", "content"]
                }
                """;
    }

    @Override
    public boolean requiresApproval() {
        return true;
    }

    /**
     * 在创建审批单前将相对时间/非标准时间规范化为明确的 yyyy-MM-dd HH:mm:ss，保证审批所见即执行所得
     */
    public String normalizeArgumentsJson(String argumentsJson) {
        try {
            JsonNode parsed = (argumentsJson == null || argumentsJson.isBlank())
                    ? objectMapper.createObjectNode()
                    : objectMapper.readTree(argumentsJson);
            ObjectNode obj = parsed.isObject() ? (ObjectNode) parsed.deepCopy() : objectMapper.createObjectNode();
            String rawTime = obj.hasNonNull("remindTime") ? obj.get("remindTime").asText("").trim() : "";
            LocalDateTime resolved = rawTime.isEmpty() ? defaultRemindTime() : parseTimeGracefully(rawTime);
            obj.put("remindTime", resolved.format(FMT));
            return objectMapper.writeValueAsString(obj);
        } catch (Exception e) {
            return argumentsJson == null || argumentsJson.isBlank() ? "{}" : argumentsJson;
        }
    }

    public String buildApprovalSummary(String argumentsJson) {
        try {
            JsonNode node = objectMapper.readTree(argumentsJson);
            String title = node.path("title").asText("群聊日程提醒");
            String rawTime = node.path("remindTime").asText("").trim();
            LocalDateTime resolved = rawTime.isEmpty() ? defaultRemindTime() : parseTimeGracefully(rawTime);
            return String.format("将于 %s 发送提醒：「%s」", resolved.format(FMT), title);
        } catch (Exception e) {
            return "创建群聊日程提醒";
        }
    }

    @Override
    public String execute(AgentToolContext context, String argumentsJson) {
        String title = "群聊日程提醒";
        String content = "";
        LocalDateTime remindAt = defaultRemindTime();
        try {
            JsonNode node = objectMapper.readTree(argumentsJson);
            if (node.hasNonNull("title") && !node.get("title").asText().isBlank()) {
                title = node.get("title").asText().trim();
            }
            if (node.hasNonNull("content") && !node.get("content").asText().isBlank()) {
                content = node.get("content").asText().trim();
            }
            if (node.hasNonNull("remindTime") && !node.get("remindTime").asText().isBlank()) {
                remindAt = parseTimeGracefully(node.get("remindTime").asText().trim());
            }
        } catch (Exception ignored) {
        }

        GroupReminderEntity entity = new GroupReminderEntity();
        entity.setConversationId(context.getConversationId());
        entity.setCreatorId(context.getTriggerUserId());
        entity.setTitle(title);
        entity.setContent(content);
        entity.setRemindAt(remindAt);
        entity.setStatus("PENDING");
        groupReminderMapper.insert(entity);

        // 统一按 Asia/Shanghai 换算触发时间戳（与 MySQL DATETIME 语义严格一致）
        long triggerEpochMs = remindAt.atZone(BIZ_ZONE).toInstant().toEpochMilli();
        redisTemplate.opsForZSet().add(RedisKeys.reminderDelayZSet(), String.valueOf(entity.getId()), triggerEpochMs);
        log.info("群提醒已落库并加入 Redis ZSet 延迟队列: reminderId={}, remindAt={}", entity.getId(), remindAt.format(FMT));

        return String.format("已为你设置提醒：\n- **主题**：%s\n- **时间**：`%s`\n\n届时会自动在本会话推送提醒。",
                entity.getTitle(), entity.getRemindAt().format(FMT));
    }

    public static LocalDateTime resolveRelativeOrDefault(String text) {
        LocalDateTime now = LocalDateTime.now(BIZ_ZONE).withNano(0);
        if (text != null) {
            Matcher sm = RELATIVE_SEC.matcher(text);
            if (sm.find()) {
                long sec = Math.max(5L, Math.min(3600L, Long.parseLong(sm.group(1))));
                return now.plusSeconds(sec);
            }
            Matcher mm = RELATIVE_MIN.matcher(text);
            if (mm.find()) {
                long min = Math.max(1L, Math.min(1440L, Long.parseLong(mm.group(1))));
                return now.plusMinutes(min);
            }
            Matcher hm = RELATIVE_HOUR.matcher(text);
            if (hm.find()) {
                long hours = Math.max(1L, Math.min(168L, Long.parseLong(hm.group(1))));
                return now.plusHours(hours);
            }
        }
        return now.plusDays(1).withHour(10).withMinute(0).withSecond(0);
    }

    private LocalDateTime defaultRemindTime() {
        return LocalDateTime.now(BIZ_ZONE).plusDays(1).withHour(10).withMinute(0).withSecond(0).withNano(0);
    }

    LocalDateTime parseTimeGracefully(String raw) {
        if (raw == null || raw.isBlank()) {
            return defaultRemindTime();
        }
        String trimmed = raw.trim().replace('T', ' ');
        try {
            return LocalDateTime.parse(trimmed, FMT);
        } catch (Exception ignored) {
        }
        try {
            return LocalDateTime.parse(trimmed, FMT_MINUTE);
        } catch (Exception ignored) {
        }
        return resolveRelativeOrDefault(trimmed);
    }
}

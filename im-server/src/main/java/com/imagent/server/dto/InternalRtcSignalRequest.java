package com.imagent.server.dto;

import com.imagent.common.protocol.payload.RtcSignalPayload;
import jakarta.validation.constraints.NotNull;
import lombok.Data;

@Data
public class InternalRtcSignalRequest {
    @NotNull
    private Long fromUserId;
    @NotNull
    private RtcSignalPayload payload;
}

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.2"
  }
  public: {
    Tables: {
      leaderboard_entries: {
        Row: {
          average_rank: number
          display_name: string
          leaderboard_id: string
          matches_played: number
          total_points: number
          updated_at: string
          wins: number
        }
        ComputedFields: never
        Insert: {
          average_rank?: number
          display_name: string
          leaderboard_id?: string
          matches_played?: number
          total_points?: number
          updated_at?: string
          wins?: number
        }
        Update: {
          average_rank?: number
          display_name?: string
          leaderboard_id?: string
          matches_played?: number
          total_points?: number
          updated_at?: string
          wins?: number
        }
        Relationships: []
      }
      player_profiles: {
        Row: {
          avatar_path: string | null
          created_at: string
          display_name: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          avatar_path?: string | null
          created_at?: string
          display_name: string
          updated_at?: string
          user_id: string
        }
        Update: {
          avatar_path?: string | null
          created_at?: string
          display_name?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      abort_unrecoverable_match: {
        Args: {
          p_lease_generation: number
          p_lease_owner: string
          p_match_id: string
          p_reason: string
        }
        Returns: Json
      }
      acquire_host_lease: {
        Args: { p_lease_owner: string; p_ttl_seconds?: number }
        Returns: Json
      }
      acquire_match_lease: {
        Args: {
          p_lease_owner: string
          p_match_id: string
          p_ttl_seconds?: number
        }
        Returns: Json
      }
      commit_match_checkpoint: {
        Args: {
          p_action_id?: string
          p_action_outcome?: Json
          p_action_payload?: Json
          p_action_user_id?: string
          p_engine_snapshot: Json
          p_event_data: Json
          p_event_type: string
          p_expected_sequence: number
          p_lease_generation?: number
          p_lease_owner?: string
          p_match_id: string
          p_pending_prompt?: Json
          p_request_hash?: string
        }
        Returns: Json
      }
      create_match_record: {
        Args: { p_engine_state_version?: number; p_room_id: string }
        Returns: string
      }
      finish_match_record_atomic: {
        Args: {
          p_lease_generation: number
          p_lease_owner: string
          p_match_id: string
          p_room_state: Json
          p_standings: Json
          p_state_version: number
        }
        Returns: Json
      }
      get_my_player_stats: {
        Args: Record<PropertyKey, never>
        Returns: {
          average_rank: number
          matches_played: number
          total_points: number
          wins: number
        }[]
      }
      load_recoverable_matches: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      persist_room_state: {
        Args: {
          p_host_user_id: string
          p_members: Json
          p_room_code: string
          p_room_id: string
          p_room_state: Json
          p_state_version: number
          p_status: string
        }
        Returns: Json
      }
      release_host_lease: {
        Args: { p_lease_generation: number; p_lease_owner: string }
        Returns: boolean
      }
      release_match_lease: {
        Args: {
          p_lease_generation: number
          p_lease_owner: string
          p_match_id: string
        }
        Returns: boolean
      }
      renew_host_lease: {
        Args: {
          p_lease_generation: number
          p_lease_owner: string
          p_ttl_seconds?: number
        }
        Returns: boolean
      }
      renew_match_lease: {
        Args: {
          p_lease_generation: number
          p_lease_owner: string
          p_match_id: string
          p_ttl_seconds?: number
        }
        Returns: boolean
      }
      set_match_pending_prompt: {
        Args: {
          p_lease_generation: number
          p_lease_owner: string
          p_match_id: string
          p_pending_prompt: Json
        }
        Returns: boolean
      }
      start_match_record_atomic: {
        Args: {
          p_engine_state_version?: number
          p_host_user_id: string
          p_lease_owner?: string
          p_members: Json
          p_room_code: string
          p_room_id: string
          p_room_state: Json
          p_state_version: number
        }
        Returns: string
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const

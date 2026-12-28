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
  game_private: {
    Tables: {
      match_action_receipts: {
        Row: {
          accepted_sequence: number | null
          action_id: string
          created_at: string
          match_id: string
          outcome: NonNullable<Json>
          request_hash: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          accepted_sequence?: number | null
          action_id: string
          created_at?: string
          match_id: string
          outcome: NonNullable<Json>
          request_hash: string
          user_id: string
        }
        Update: {
          accepted_sequence?: number | null
          action_id?: string
          created_at?: string
          match_id?: string
          outcome?: NonNullable<Json>
          request_hash?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "match_action_receipts_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
        ]
      }
      match_events: {
        Row: {
          created_at: string
          event_data: NonNullable<Json>
          event_type: string
          match_id: string
          sequence: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          event_data?: NonNullable<Json>
          event_type: string
          match_id: string
          sequence: number
        }
        Update: {
          created_at?: string
          event_data?: NonNullable<Json>
          event_type?: string
          match_id?: string
          sequence?: number
        }
        Relationships: [
          {
            foreignKeyName: "match_events_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
        ]
      }
      match_results: {
        Row: {
          created_at: string
          match_id: string
          points: number
          rank: number
          seat: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          match_id: string
          points: number
          rank: number
          seat: number
          user_id: string
        }
        Update: {
          created_at?: string
          match_id?: string
          points?: number
          rank?: number
          seat?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "match_results_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
        ]
      }
      matches: {
        Row: {
          action_sequence: number
          completed_at: string | null
          created_at: string
          engine_snapshot: Json | null
          engine_state_version: number
          failure_code: string | null
          id: string
          pending_prompt: Json | null
          room_id: string
          standings: Json | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          action_sequence?: number
          completed_at?: string | null
          created_at?: string
          engine_snapshot?: Json | null
          engine_state_version?: number
          failure_code?: string | null
          id?: string
          pending_prompt?: Json | null
          room_id: string
          standings?: Json | null
          status?: string
          updated_at?: string
        }
        Update: {
          action_sequence?: number
          completed_at?: string | null
          created_at?: string
          engine_snapshot?: Json | null
          engine_state_version?: number
          failure_code?: string | null
          id?: string
          pending_prompt?: Json | null
          room_id?: string
          standings?: Json | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "matches_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: true
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      room_members: {
        Row: {
          connected: boolean
          disconnected_at: string | null
          display_name: string
          joined_at: string
          ready: boolean
          reconnect_expires_at: string | null
          room_id: string
          seat: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          connected?: boolean
          disconnected_at?: string | null
          display_name: string
          joined_at?: string
          ready?: boolean
          reconnect_expires_at?: string | null
          room_id: string
          seat: number
          user_id: string
        }
        Update: {
          connected?: boolean
          disconnected_at?: string | null
          display_name?: string
          joined_at?: string
          ready?: boolean
          reconnect_expires_at?: string | null
          room_id?: string
          seat?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "room_members_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      rooms: {
        Row: {
          created_at: string
          finished_at: string | null
          host_user_id: string
          id: string
          room_code: string
          room_state: NonNullable<Json>
          started_at: string | null
          state_version: number
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          finished_at?: string | null
          host_user_id: string
          id?: string
          room_code: string
          room_state: NonNullable<Json>
          started_at?: string | null
          state_version?: number
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          finished_at?: string | null
          host_user_id?: string
          id?: string
          room_code?: string
          room_state?: NonNullable<Json>
          started_at?: string | null
          state_version?: number
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      [_ in never]: never
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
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
      commit_match_checkpoint: {
        Args: {
          p_action_id?: string
          p_action_outcome?: Json
          p_action_user_id?: string
          p_engine_snapshot: Json
          p_event_data: Json
          p_event_type: string
          p_expected_sequence: number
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
      set_match_pending_prompt: {
        Args: { p_match_id: string; p_pending_prompt: Json }
        Returns: boolean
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
  game_private: {
    Enums: {},
  },
  public: {
    Enums: {},
  },
} as const
